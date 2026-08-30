#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    apply = (ROOT / 'spike/files/spike-apply').read_text()
    rpcd = (ROOT / 'luci-app-spike/root/usr/share/rpcd/ucode/luci.spike').read_text()
    view = (ROOT / 'luci-app-spike/htdocs/luci-static/resources/view/spike/gateway.js').read_text()
    assert 'preflight_operation()' in apply
    assert 'run_capture_recover()' in apply
    assert 'capture-recover --file "$EFFECTIVE_PROFILE" --json' in apply
    assert 'gateway_preflight:' in rpcd
    assert 'capture_recover:' in rpcd
    assert 'spike.gatewayPreflight()' in view
    assert 'spike.captureRecover()' in view


if __name__ == '__main__':
    main()
