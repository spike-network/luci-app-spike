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


if __name__ == '__main__':
    main()
