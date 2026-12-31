"""Run the Rust apply worker with local service and API doubles."""

import json
from pathlib import Path
import shutil
import signal
import subprocess


def write_helper(path, body):
    path.write_text("#!/bin/sh\nset -eu\n" + body)
    path.chmod(0o700)


def install_service(root, helpers, env):
    Path(env["SPIKE_STATE"]).mkdir(parents=True, exist_ok=True)
    context = root / "runtime"
    context.mkdir()
    (context / "service-context.lock").touch()
    (context / "service-context.json").write_text(json.dumps({
        "version": 1, "generation": "mock-generation", "enabled": "1", "gateway_enabled": "0",
        "capture": "none", "tun_name": "mock-tun", "gateway_interface": "mock-lan",
    }))
    client = context / "control.sock.client.json"
    client.write_text(json.dumps({
        "format": "spike-local-control-client", "schema_version": 1,
        "socket": str(context / "control.sock"), "startup_generation": "mock-generation",
        "event_namespace": "mock-process", "bearer": "mock-secret",
    }))
    client.chmod(0o600)
    env.update(SPIKE_API=str(helpers / "api"), SPIKE_PROC=str(root / "proc"),
               SPIKE_RUNTIME=str(context), SPIKE_BINARY=str(helpers / "mock-engine"))
    env.pop("SPIKE_APPLY_LEASE_FD", None)
    env.pop("SPIKE_APPLY_MANAGED", None)
    # Keep the downloader's UCI and validation doubles distinct from the
    # process helpers used by the Rust coordinator.
    download_uci = helpers / "uci"
    if download_uci.exists():
        download_uci.rename(helpers / "download-uci")
    if (helpers / "ctl").exists():
        (helpers / "ctl").rename(helpers / "download-ctl")
    env["SPIKE_CTL"] = str(helpers / "ctl")
    control = r'''
operation() { cat "$SPIKE_RUN/lock/operation_id"; }
worker_pid() { cat "$SPIKE_RUN/lock/pid"; }
block_status() { touch "$SPIKE_RUN/operations/$(operation)/state.json.tmp.$(worker_pid)"; }
block_restore() {
    previous="$SPIKE_STATE/profile-recovery/previous.conf"
    mv "$previous" "$SPIKE_STATE/profile-recovery/previous.unblocked"
    mkdir "$previous"
}
'''
    for name, body in {
        "uci": r'''
case "$2:${3:-}" in
    get:*.main.enabled) [ "$MOCK_FAULT" = baseline ] && echo 0 || echo 1 ;;
    get:*.main.profile) echo "${MOCK_PROFILE:-fixture.conf}" ;;
    get:*.main.apply_ready_timeout) echo 10 ;;
    -X:show) echo 'spike.fixture=subscription' ;;
    get:*.fixture.name) echo fixture ;;
    changes:spike) : ;;
    *) exec "$FIXTURE_ROOT/bin/download-uci" "$@" ;;
esac
''',
        "ctl": r'''
if [ "${SPIKE_APPLY_MANAGED:-0}" = 1 ]; then
    exec "$FIXTURE_ROOT/bin/download-ctl" "$@"
fi
if [ "$1" = check ]; then
    case "$MOCK_FAULT" in
        validation) exit 1 ;;
        runtime-intent)
            cp "$SPIKE_STATE/profile-recovery/mutation-intent" "$FIXTURE_ROOT/runtime-intent-seen"
            exit 1 ;;
    esac
fi
printf '%s\n' '{"ok":true}'
''',
        "pidof": '[ "$(cat "$FIXTURE_ROOT/running")" = 1 ] && echo 42424',
        "api": control + r'''
case "$2" in
    /spike/ready) [ "$MOCK_FAULT" != profile-readiness ]; printf '%s\n' '{"ok":true,"status":"ready"}' ;;
    /spike/reload/preview)
        case "$MOCK_FAULT" in profile-kill) kill -KILL "$(worker_pid)" ;; esac
        printf '%s\n' '{"ok":true,"restart_required":[]}' ;;
    /spike/reload)
        echo reload >> "$FIXTURE_ROOT/actions"
        cache="$SPIKE_STATE_ROOT/subscriptions/fixture"
        if [ ! -d "$FIXTURE_ROOT/cache-at-runtime" ]; then cp -R "$cache" "$FIXTURE_ROOT/cache-at-runtime"; fi
        if [ ! -e "$FIXTURE_ROOT/injected" ]; then
            touch "$FIXTURE_ROOT/injected"
            case "$MOCK_FAULT" in
                reload-rejected) exit 1 ;;
                restore-after-reload) block_restore; exit 1 ;;
                snapshot) ln -s "$FIXTURE_ROOT/config" "$SPIKE_ETC/.client-policy.current.sgmodule" ;;
                profile-signal) kill -TERM "$(worker_pid)" ;;

                subscription-marker) mkdir "$cache/update_operation_id" ;;
                cache-last_modified) rm "$cache/last_modified"; mkdir "$cache/last_modified" ;;
            esac
        fi
        cp "$SPIKE_ETC/profiles/.spike-effective" "$FIXTURE_ROOT/runtime.conf"
        if [ "$MOCK_FAULT" = runtime-kill ]; then kill -KILL "$(worker_pid)"; fi
        printf '%s\n' '{"ok":true}' ;;
    *) exit 1 ;;
esac
''',
        "sync": control + r'''
case "$MOCK_FAULT" in
    snapshot-kill) kill -KILL "$(worker_pid)" ;;
    signal) kill -TERM "$(worker_pid)" ;;
    status|retry-status) block_status ;;
esac
cp "$SPIKE_RUN/operations/$(operation)/state.json" "$FIXTURE_ROOT/status-before-cache-commit.json"
''',
    }.items():
        write_helper(helpers / name, body)
    write_helper(root / "init", control + r'''
case "$1" in
    render_candidate) cp "$SPIKE_ETC/profiles/fixture.conf" "$2"; exit ;;
    sync_subscriptions) exit ;;
    stop|start|restart) echo "$1" >> "$FIXTURE_ROOT/actions" ;;
    *) exit 1 ;;
esac
[ ! -e "$FIXTURE_ROOT/$1-fails" ]
case "$1" in
    stop) echo 0 > "$FIXTURE_ROOT/running" ;;
    start|restart)
        echo 1 > "$FIXTURE_ROOT/running"
        cp "$SPIKE_ETC/profiles/.spike-effective" "$FIXTURE_ROOT/runtime.conf"
        case "$MOCK_FAULT/$1" in
            status/*) block_status ;;
            restore-after-start/start) block_restore; exit 1 ;;
        esac ;;
esac
''')


def run_worker(test, operation, action, argument, **overrides):
    directory = test.root / "run/operations" / operation
    directory.mkdir(parents=True, exist_ok=True)
    state = directory / "state.json"
    state.write_text(json.dumps({
        "operation_id": operation, "action": action, "phase": "queued",
        "result": "running", "message": "mock-queued", "started_at": 99, "updated_at": 99, "action_taken": "none",
    }))
    lock = test.root / "run/lock"
    shutil.rmtree(lock, ignore_errors=True)
    lock.mkdir()
    (lock / "operation_id").write_text(operation + "\n")
    env = dict(test.env, MOCK_FAULT="none", SCENARIO="valid") | overrides
    result = subprocess.run([test.apply, "_run", operation, action, argument],
                            env=env, capture_output=True, text=True, timeout=30)
    if result.returncode != -signal.SIGKILL:
        test.assertFalse(lock.exists(), result.stderr)
        for name in ("subscription-stage", "subscription-finalize", "profile-checked.conf"):
            test.assertFalse((directory / name).exists(), result.stderr)
    return result, json.loads(state.read_text())
