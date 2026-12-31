"use strict";
"require baseclass";
"require ui";
"require tools.spike as spike";

let flushing = false;
let cacheSequence = 0;
if (typeof window !== "undefined")
  window.addEventListener("pagehide", () => { cacheSequence++; });

// Manual refresh, initial load and post-flush retries share one ordering.
async function readCache(sequence, namespace) {
  const cache = await spike.dnsCache().catch(() => null);
  if (sequence !== cacheSequence) return;
  if (cache?.code === "runtime_changed" || (namespace && cache && cache.event_namespace !== namespace))
    return { error: _("The runtime changed. Refresh the cache."), code: "runtime_changed" };
  if (!Array.isArray(cache?.dnsCache) || cache.ok === false || cache.error ||
      cache.dnsCache.some((row) => !row || typeof row !== "object" || Array.isArray(row)))
    return { error: _("Request failed") };
  return cache;
}

return baseclass.extend({
  readCache: async function () {
    if (!flushing) return readCache(++cacheSequence);
  },

  confirmFlush: function (handlers) {
    let submitted = false;
    return ui.showModal(_("Flush DNS cache"), [
      E(
        "p",
        _(
          "Clear all cached DNS answers and fake-IP/real-IP mappings? Existing connections stay open; subsequent lookups resolve again.",
        ),
      ),
      E("div", { class: "right" }, [
        E("button", { class: "btn", click: ui.hideModal }, _("Cancel")),
        E(
          "button",
          {
            class: "btn cbi-button-negative",
            click: async function () {
              if (submitted) return;
              submitted = true;
              ui.hideModal();
              if (flushing)
                return handlers.onError({ error: _("A DNS cache flush is already in progress.") });
              flushing = true;
              const sequence = ++cacheSequence;
              const current = () => sequence === cacheSequence && handlers.root?.isConnected !== false;
              try {
                const result = await spike.dnsFlush().catch(() => null);
                if (!current()) return;
                if (result?.ok !== true || result.error)
                  return handlers.onError({
                    code: result?.code,
                    error: _("Unable to confirm DNS cache flush. Check the current runtime state before retrying."),
                  });
                handlers.onFlushed(result);
                let reading = false;
                const retry = async () => {
                  if (reading || !current()) return;
                  reading = true;
                  const cache = await readCache(sequence, result.event_namespace);
                  reading = false;
                  if (!current()) return;
                  if (cache.code === "runtime_changed") return handlers.onError(cache);
                  if (!cache.error) return handlers.onCache(cache);
                  handlers.onError({
                    error: _("DNS cache was cleared, but its current contents could not be read. Refresh cache to retry."),
                  }, retry);
                };
                await retry();
              } finally {
                flushing = false;
              }
            },
          },
          _("Flush"),
        ),
      ]),
    ]);
  },
});
