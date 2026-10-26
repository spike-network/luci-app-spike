"use strict";
"require baseclass";
"require ui";
"require tools.spike as spike";

let flushing = false;
let flushSequence = 0;

return baseclass.extend({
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
              const sequence = ++flushSequence;
              let confirmed = false;
              let reading = false;
              const readCache = async () => {
                if (reading || sequence !== flushSequence) return;
                reading = true;
                try {
                  const cache = await spike.dnsCache();
                  if (sequence !== flushSequence) return;
                  if (!Array.isArray(cache?.dnsCache) || cache.error)
                    throw new Error("Invalid DNS cache response");
                  handlers.onCache(cache);
                } catch {
                  if (sequence === flushSequence)
                    handlers.onError(
                      {
                        error: _(
                          "DNS cache was cleared, but its current contents could not be read. Refresh cache to retry.",
                        ),
                      },
                      readCache,
                    );
                } finally {
                  reading = false;
                }
              };
              try {
                const result = await spike.dnsFlush();
                if (result?.ok !== true || result.error) throw new Error("Unconfirmed DNS flush");
                confirmed = true;
                handlers.onFlushed(result);
                await readCache();
              } catch {
                handlers.onError({
                  error: confirmed
                    ? _(
                        "DNS cache was cleared, but its current contents could not be read. Refresh cache to retry.",
                      )
                    : _(
                        "Unable to confirm DNS cache flush. Check the current runtime state before retrying.",
                      ),
                });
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
