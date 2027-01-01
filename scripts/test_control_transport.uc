// Driver for test_control_transport.py: loads a path-adjusted copy of the
// rpcd plugin and runs an RPC or call_api. ARGV: plugin path, cases file.
'use strict';

import { readfile } from 'fs';

const plugin = loadfile(ARGV[0])();
const cases = json(readfile(ARGV[1]));
const results = [];
for (let item in cases)
	push(results, item.rpc ? plugin['luci.spike'][item.rpc].call({}) :
		plugin.call_api(item.method, item.path, item.body, item.include_status, item.namespace));
print(sprintf('%J', { transport: plugin.control_transport(), results }), '\n');
