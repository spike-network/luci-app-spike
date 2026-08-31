#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    rpcd = (ROOT / 'luci-app-spike/root/usr/share/rpcd/ucode/luci.spike').read_text()
    view = (ROOT / 'luci-app-spike/htdocs/luci-static/resources/view/spike/clients.js').read_text()
    connections = (ROOT / 'luci-app-spike/htdocs/luci-static/resources/view/spike/connections.js').read_text()
    assert "call_api('GET', '/spike/devices')" in rpcd
    assert "call_api('PUT', '/spike/devices/' + mac, { name })" in rpcd
    assert "call_api('DELETE', '/spike/devices/' + mac)" in rpcd
    assert 'spike.deviceSet(mac' in view
    assert "get('client')" in connections
    init = (ROOT / 'spike/files/spike.init').read_text()
    assert 'config_foreach append_client_policy client_policy' in init
    assert '#!spike-managed-client-policy=true' in init
    assert 'SRC-IP,%s,%s' in init
    assert "form.GridSection, 'client_policy'" in view
    assert 'policySection.sortable = true' in view
    assert 'They affect new connections only.' in view


if __name__ == '__main__':
    main()
