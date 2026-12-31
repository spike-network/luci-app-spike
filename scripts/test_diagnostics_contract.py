#!/usr/bin/env python3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    rpcd = (ROOT / 'luci-app-spike/root/usr/share/rpcd/ucode/luci.spike').read_text()
    view = (ROOT / 'luci-app-spike/htdocs/luci-static/resources/view/spike/diagnostics.js').read_text()
    doctor_rpc = rpcd.split("\n\tdoctor: {", 1)[1].split("\n\tcheck: {", 1)[0]
    assert "SPIKE_APPLY + ' doctor'" in doctor_rpc
    assert "profile_path(" not in doctor_rpc and "SPIKE_CTL" not in doctor_rpc
    assert "' --gateway'" in doctor_rpc
    assert "configuration_source" in view
    assert "call_api('POST', '/spike/rules/explain', body)" in rpcd
    for field in ('policy_chain', 'underlying_chain', 'groups', 'steps', 'restart_required'):
        assert field in view
    assert "E('summary', _('Technical details')), pre(result)" in view
    assert ".routeExplain({" in view
    assert view.count("spike.messageText(err?.message)") >= 4


if __name__ == '__main__':
    main()
