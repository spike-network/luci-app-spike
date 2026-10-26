# UI audit fixes

- UI04: Activity links to Overview for lifecycle controls. Overview remains the
  single UI owner of transition admission and profile/configuration recovery;
  Activity retains operation history and background task observation.
- UI07: DNS cache, module/provider inventories and lifecycle status/history show
  read failures separately from empty/idle states. Read-only refresh actions allow
  recovery; a failed refresh preserves previously loaded inventory rows.
