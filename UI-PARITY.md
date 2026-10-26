# UI audit fixes

- UI15: the route form and read-only RPC bridge carry URL, User-Agent and
  process path/cgroup in addition to source/destination metadata. Optional blanks
  are omitted by the RPC; invalid optional ports now fail visibly instead of
  being silently dropped. Bounded string validation never echoes invalid values.

- UI18: connection details show ordered group decisions, process
  name/PID/path/container/lookup, individual phase durations and absolute event
  times with microsecond offsets. Missing phase/event observations are marked
  unavailable; total duration is never substituted for a phase. Runtime/user
  strings remain plain text and are not translated.

- UI13: all current Core automatic kinds, including load-balance and subnet,
  allow pinning members and restoring automatic selection. Unknown future kinds
  remain inactive. The original proposed restriction for mac was incorrect:
  Core supports manual selection for every current group kind, and native
  clients already follow that behavior.

- UI04: Activity links to Overview for lifecycle controls. Overview remains the
  single UI owner of transition admission and profile/configuration recovery;
  Activity retains operation history and background task observation.
- UI07: DNS cache, module/provider inventories and lifecycle status/history show
  read failures separately from empty/idle states. Read-only refresh actions allow
  recovery; a failed refresh preserves previously loaded inventory rows.
- UI03: Module mutations persist only operation ID, task namespace and phase
  before submission, then observe Core-owned tasks across page reloads. Lost
  receipts and changed runtimes retain an unconfirmed result and lock mutations;
  retry only reads status. Forgetting observation requires confirmation and a
  fresh successful query with no active task. Older Core versions use the
  synchronous endpoint only after an explicit HTTP 404 capability response;
  inventory never proves completion of a lost legacy request. Polling stops
  after three failed queries or when the page disconnects. RPC read/write ACLs
  remain separate; no mutation payload or resource URL is persisted.
- UI06: Provider task observation distinguishes transport/invalid responses,
  evicted tasks and changed namespaces. The page keeps the original reference
  and last known task, explicitly marks the result as unconfirmed, and offers a
  status-only retry. Failed queries stop after three attempts; missing/changed
  tasks stop immediately. No retry replays a resource update or treats a reused
  numeric ID as the original task.
- UI10: DNS and Diagnostics share the same DNS flush confirmation and execution.
  Both explain cached answers and fake-IP/real-IP mappings, invalidate their old
  snapshot only after a confirmed flush, then read current cache contents. Query
  failures remain distinct from a failed/unconfirmed flush and use safe feedback.
  Both entries offer a status-only cache retry; a delayed retry cannot overwrite
  the snapshot from a later flush.
