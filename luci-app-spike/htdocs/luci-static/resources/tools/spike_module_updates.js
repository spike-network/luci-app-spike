"use strict";
"require baseclass";

const STORAGE_KEY = "spike.luci.module-update";
const active = (phase) => ["submitting", "running", "unknown"].includes(phase);
// An unreadable stored reference names no task, so it is treated as an
// unconfirmed operation that can be forgotten once no task is running.
const unreadable = () => ({ id: "", namespace: null, phase: "unknown" });
const messages = {
  query: _("Unable to check module updates. Retry the status query."),
  unknown: _("Module update result is unconfirmed. Check again before submitting changes."),
  storage: _("Module task storage is unavailable. No new update was submitted."),
  failed: _("Module update failed. Inspect the current module and runtime state."),
  rejected: _("Module update was not accepted."),
  busy: _("A module update is already in progress."),
};

class ModuleUpdates {
  constructor(api, storage, makeId) {
    this.api = api;
    this.storage = storage;
    this.makeId =
      makeId ||
      (() =>
        Array.from(crypto.getRandomValues(new Uint32Array(4)), (word) =>
          word.toString(16).padStart(8, "0"),
        ).join("-"));
    this.ref = null;
    this.namespace = null;
    this.error = "";
    this.queryFailed = true;
    this.canDismiss = false;
    this.otherRunning = false;
    this.submitting = false;
  }

  read() {
    let raw, value;
    try {
      raw = this.storage.getItem(STORAGE_KEY);
    } catch {
      throw new Error(messages.storage);
    }
    if (!raw) return null;
    try {
      value = JSON.parse(raw);
    } catch {
      return unreadable();
    }
    if (
      !value ||
      typeof value.id !== "string" ||
      !/^[A-Za-z0-9-]{1,64}$/.test(value.id) ||
      !(value.namespace === null || typeof value.namespace === "string") ||
      !["submitting", "running", "unknown", "succeeded", "failed"].includes(value.phase)
    )
      return unreadable();
    return { id: value.id, namespace: value.namespace, phase: value.phase };
  }

  write(next) {
    if (JSON.stringify(this.read()) !== JSON.stringify(this.ref)) throw new Error(messages.query);
    if (next) this.storage.setItem(STORAGE_KEY, JSON.stringify(next));
    else this.storage.removeItem(STORAGE_KEY);
    this.ref = next;
  }

  state() {
    return {
      id: this.ref?.id || null,
      phase: this.ref?.phase || null,
      error: this.error,
      locked:
        this.submitting || this.queryFailed || this.otherRunning || active(this.ref?.phase),
      busy: this.otherRunning,
      queryFailed: this.queryFailed,
      canDismiss: this.canDismiss,
    };
  }

  accept(task, namespace) {
    if (
      task?.schema_version !== 1 ||
      !/^[A-Za-z0-9-]{1,64}$/.test(task.id || "") ||
      task.task_namespace !== namespace ||
      !["running", "succeeded", "failed"].includes(task.status)
    )
      throw new Error(messages.query);
    this.write({ id: task.id, namespace, phase: task.status });
    this.error = task.status === "failed" ? this.api.statusError?.(task) || messages.failed : "";
  }

  check() {
    if (this.submitting) return Promise.resolve(this.state());
    if (!this.checking)
      this.checking = this.observe().finally(() => {
        this.checking = null;
      });
    return this.checking;
  }

  async observe() {
    this.canDismiss = false;
    this.queryFailed = false;
    this.otherRunning = false;
    this.error = "";
    try {
      this.ref = this.read();
      const list = await this.api.moduleUpdateTasks();
      if (list?.http_status === 404) {
        const inventory = await this.api.modules();
        if (inventory?.error || !Array.isArray(inventory?.modules)) throw new Error(messages.query);
        this.namespace = null;
        if (active(this.ref?.phase)) {
          this.write({ ...this.ref, phase: "unknown" });
          this.error = messages.unknown;
          this.canDismiss = true;
        } else if (this.ref?.phase === "failed") this.error = messages.failed;
        return this.state();
      }
      if (
        list?.error ||
        list?.schema_version !== 1 ||
        !list.task_namespace ||
        !Array.isArray(list.tasks)
      )
        throw new Error(messages.query);
      this.namespace = list.task_namespace;
      const running = list.tasks.find((task) => task.status === "running");
      const matched =
        this.ref?.namespace === list.task_namespace
          ? list.tasks.find((task) => task.id === this.ref.id)
          : null;
      if (this.ref && active(this.ref.phase) && !matched) {
        this.write({ ...this.ref, phase: "unknown" });
        this.error = messages.unknown;
        this.canDismiss = !running;
      } else if (matched && (active(this.ref.phase) || !running)) {
        // Report this reference's own completion before observing another task.
        this.accept(matched, list.task_namespace);
        this.otherRunning = !!running && running !== matched;
      } else if (running) {
        this.accept(running, list.task_namespace);
      } else if (this.ref?.phase === "failed") this.error = messages.failed;
    } catch (error) {
      this.error = error?.message === messages.storage ? messages.storage : messages.query;
      this.queryFailed = true;
    }
    return this.state();
  }

  async start(changes, legacy) {
    const before = await this.check();
    if (this.submitting || before.locked) {
      this.error = before.error || messages.busy;
      return this.state();
    }
    let ref;
    try {
      ref = { id: this.makeId(), namespace: this.namespace, phase: "submitting" };
      if (!/^[A-Za-z0-9-]{1,64}$/.test(ref.id)) throw new Error(messages.storage);
      this.write(ref);
    } catch {
      this.error = messages.storage;
      this.queryFailed = true;
      return this.state();
    }
    this.submitting = true;
    this.error = "";
    try {
      if (ref.namespace) {
        const task = await this.api.moduleUpdateStart({
          id: ref.id,
          task_namespace: ref.namespace,
          changes,
        });
        if ([400, 401, 403, 404, 409, 422].includes(task?.http_status)) {
          this.write({ ...ref, phase: "failed" });
          this.error = this.api.errorText?.(task, messages.rejected) || messages.rejected;
        } else {
          if (task?.id !== ref.id) throw new Error(messages.unknown);
          this.accept(task, ref.namespace);
        }
      } else {
        const result = await legacy();
        const phase = result?.ok === true ? "succeeded" : result?.error ? "failed" : "unknown";
        this.write({ ...ref, phase });
        this.error =
          phase === "succeeded" ? "" : phase === "failed" ? this.api.errorText?.(result, messages.failed) || messages.failed : messages.unknown;
      }
    } catch {
      this.error = messages.unknown;
      try {
        this.write({ ...ref, phase: "unknown" });
      } catch {
        this.queryFailed = true;
      }
    } finally {
      this.submitting = false;
    }
    return this.state();
  }

  async dismissUnknown() {
    await this.check();
    if (this.ref?.phase !== "unknown" || !this.canDismiss) throw new Error(messages.query);
    this.write(null);
    this.error = "";
    this.canDismiss = false;
    return this.state();
  }
}

return baseclass.extend({
  create: (api, storage, makeId) => new ModuleUpdates(api, storage, makeId),
});
