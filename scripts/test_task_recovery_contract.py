#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

tasks = (ROOT / "luci-app-spike/htdocs/luci-static/resources/tools/spike_tasks.js").read_text()
providers = (ROOT / "luci-app-spike/htdocs/luci-static/resources/view/spike/providers.js").read_text()
operations = (ROOT / "luci-app-spike/htdocs/luci-static/resources/view/spike/operations.js").read_text()
groups = (ROOT / "luci-app-spike/htdocs/luci-static/resources/view/spike/groups.js").read_text()

assert "MAX_PROVIDER_TASKS = 20" in tasks
assert "providerRefreshTasks" in tasks
assert "rememberProviderRefresh" in tasks
assert "tools.spike_tasks as taskState" in providers
assert "taskState.rememberProviderRefresh(task)" in providers
assert "this.taskBox.hidden = tasks.length === 0" in providers
assert "spike-providers-table" in providers
assert "scheduleRefreshPoll" in providers
assert "refreshTaskProgressLabel" in providers
assert "'disabled': providerView.refreshState(provider) !== 'idle' ? '' : null" in providers
assert "if (activeRefreshTask(this.tasks))" not in providers
assert "}, 350)" in providers
assert "spike.groupTestTasks(100)" in operations
assert "spike.providerRefreshTask(ref.id)" in operations
assert "Background tasks" in operations
assert "spike-operations-table" in operations
assert "spike-task-table" in operations
assert "Core-owned tests and refreshes continue" in operations
assert "spike.groupTestTasks(100)" in groups
assert "activeGroupTask" in groups
assert "memberTestPending" in groups
assert "rememberTaskTargets" in groups
assert "requested_member || task?.member" in groups
assert "active_tasks" in groups
assert "tested_at_unix_ms" in groups
assert "this.submittingTests" in groups
assert "this.testTargets.set(String(task.id), member)" in groups
assert "this.syncTestState()" in groups

print("ok  background task recovery contract")
