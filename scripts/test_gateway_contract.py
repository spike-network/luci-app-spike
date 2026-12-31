#!/usr/bin/env python3
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def main():
    rpcd = (ROOT / 'luci-app-spike/root/usr/share/rpcd/ucode/luci.spike').read_text()
    view = (ROOT / 'luci-app-spike/htdocs/luci-static/resources/view/spike/gateway.js').read_text()
    assert 'gateway_preflight:' in rpcd
    assert "args.ubus_rpc_session = session" in rpcd
    assert "bus.defer('uci', 'get', args" in rpcd
    assert "run('SPIKE_CONFIG=' + quote(path) + ' ' + SPIKE_APPLY + ' preflight')" in rpcd
    assert 'capture_recover:' in rpcd
    assert "submit_apply('capture-recover')" in rpcd
    assert 'renderPreflight' in view
    assert "preflightState('check', report)" in view
    assert "preflightState('capture', report)" in view
    assert "preflightState('doctor', report)" in view
    assert 'spike.gatewayPreflight()' in view
    assert 'spike.captureRecover()' in view
    # Exercise the form callbacks with current field values from a second option.
    subprocess.run(["node", "-e", """
const assert = require('node:assert/strict');
const view = require('node:fs').readFileSync(0, 'utf8');
const validate = (name, config, value) => {
  const field = key => ({ formvalue: id => { assert.equal(id, 'main'); return config[key]; } });
  const source = view.split(name + '.validate = ')[1].split('\\n\\t\\t};')[0] + '}';
  return new Function('capture', 'enabled', 'tproxyMode', '_', 'return ' + source)(
    field('capture'), field('enabled'), field('mode'), text => text
  )('main', value);
};
const gateway = { capture: 'tun', enabled: '1' };
assert.equal(typeof validate('autoRoute', gateway, '0'), 'string');
assert.equal(validate('autoRoute', gateway, '1'), true);
assert.equal(validate('autoRoute', { ...gateway, enabled: '0' }, '0'), true);
assert.equal(typeof validate('tproxyPort', { mode: 'managed' }, '5353'), 'string');
assert.equal(validate('tproxyPort', { mode: 'manual' }, '5353'), true);
assert.equal(validate('tproxyPort', { mode: 'managed' }, '6154'), true);
"""], input=view, text=True, check=True)
    assert 'GATEWAY_RECIPES' in view
    assert "'tproxy-fake-ip'" in view
    assert "'tproxy-redir-host'" in view
    assert "'tun-fake-ip'" in view
    assert 'this.map.save()' in view
    assert 'spike.gatewayPreflight()' in view
    assert 'it does not apply or bypass preflight' in view
    assert 'spike.messageText(err?.message)' in view


if __name__ == '__main__':
    main()
