#!/usr/bin/env python3
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / 'scripts/fixtures/control-api-v1.json'
CORE_FIXTURE = (
    Path(os.environ.get('SPIKE_CORE_DIR', ROOT.parent / 'spike-core'))
    / 'tests/fixtures/control-api-v1.json'
)
CLI = ROOT / 'spike/files/spike-api'
CONNECTIONS = ROOT / 'luci-app-spike/htdocs/luci-static/resources/view/spike/connections.js'
RPC = ROOT / 'luci-app-spike/root/usr/share/rpcd/ucode/luci.spike'


def main():
    if CORE_FIXTURE.exists():
        assert FIXTURE.read_bytes() == CORE_FIXTURE.read_bytes(), (
            f'{FIXTURE} drifted from {CORE_FIXTURE}'
        )
    else:
        print('skip Control API fixture drift check (set SPIKE_CORE_DIR)')
    contract = json.loads(FIXTURE.read_text())
    assert contract['schema_version'] == 1
    assert contract['api_version'] == 1
    assert contract['minimum_supported_api_version'] == 1
    assert contract['ok'] is True
    assert contract['features']['provider_refresh_independent'] == 1
    assert contract['features']['provider_refresh_tasks'] == 3
    required = {
        'connection_decision_trace',
        'group_test_tasks',
        'provider_refresh_tasks',
        'reload_preview',
        'runtime_event_stream',
        'runtime_log_stream',
        'session_pool_metrics',
    }
    assert required <= contract['features'].keys()
    assert 'Spike-Control-Api-Version:1' in CLI.read_text()
    assert 'row.decision_trace' in CONNECTIONS.read_text()
    rpc = RPC.read_text()
    assert "args: { id: '', ids: [] }" in rpc
    assert "body.ids = args.ids" in rpc
    tools = (ROOT / 'luci-app-spike/htdocs/luci-static/resources/tools/spike.js').read_text()
    assert "callProviderRefreshStart('', id)" in tools
    assert "call_api('POST', '/spike/select', { group, member, retest_active: false })" in rpc
    assert "call_api('DELETE', '/spike/select', { group, retest_active: false })" in rpc
    assert "call_api('POST', '/spike/policies/avoided', { action, policies: [ policy ] })" in rpc
    assert "callPolicyAvoid(action, policy)" in tools


if __name__ == '__main__':
    main()
