import { popen, readfile, stat } from 'fs';

const port = ARGV[0];
const jail = ARGV[1];
const expected = json(readfile(ARGV[2]))['luci-app-spike'];
const anonymous = '00000000000000000000000000000000';
function check(value, message) {
	if (!value) die(message + '\n');
}
function quote(value) {
	return "'" + replace(value, "'", "'\\''") + "'";
}
function rpc_response(sid, object, method, args) {
	const data = sprintf('%J', { jsonrpc: '2.0', id: 1, method: 'call', params: [sid, object, method, args || {}] });
	const proc = popen('curl -fsS --max-time 5 -H "Content-Type: application/json" --data ' + quote(data) + ' http://127.0.0.1:' + port + '/ubus', 'r');
	const body = proc.read('all');
	check(proc.close() == 0, 'HTTP request failed');
	const result = json(body);
	check(type(result) == 'object', 'invalid JSON-RPC response: ' + body);
	return result;
}
function rpc(sid, object, method, args) {
	const response = rpc_response(sid, object, method, args);
	check(type(response.result) == 'array', 'JSON-RPC call failed: ' + sprintf('%J', response));
	return response.result;
}
function denied(sid, object, method, args) {
	const response = rpc_response(sid, object, method, args);
	return type(response.error) == 'object' && response.error.code == -32002;
}
function login(user) {
	const response = rpc(anonymous, 'session', 'login', { username: user, password: 'mock-pass' });
	check(response[0] == 0 && length(response[1].ubus_rpc_session) == 32, 'fixture login failed');
	return response[1].ubus_rpc_session;
}
const reader = login('acl-reader');
const writer = login('acl-writer');
function access(sid, scope, object, method) {
	const result = rpc(sid, 'session', 'access', { scope, object, function: method });
	check(result[0] == 0, 'session access query failed');
	return result[1].access == true;
}
for (let method in expected.read.ubus['luci.spike']) {
	check(access(reader, 'ubus', 'luci.spike', method), 'reader cannot access ' + method);
	check(access(writer, 'ubus', 'luci.spike', method), 'writer lost inherited read ' + method);
}
for (let method in expected.write.ubus['luci.spike']) {
	check(!access(reader, 'ubus', 'luci.spike', method), 'reader has write permission: ' + method);
	check(access(writer, 'ubus', 'luci.spike', method), 'writer lacks ' + method);
	check(denied(reader, 'luci.spike', method), 'write method not denied at HTTP boundary: ' + method);
}
check(!access(reader, 'ubus', 'luci.spike', 'api'), 'reader can reach removed generic API');
check(!access(writer, 'ubus', 'luci.spike', 'api'), 'writer can reach removed generic API');
for (let method in ['status', 'groups']) {
	const result = rpc(reader, 'luci.spike', method);
	check(result[0] == 0 && result[1].ok == true && result[1].method == 'GET', 'reader query failed: ' + method);
}
const settings = rpc(reader, 'luci.spike', 'settings_summary');
check(settings[0] == 0 && settings[1].enabled == true && settings[1].profile == 'mock.conf', 'summary failed');
check(length(keys(settings[1])) == 3 && settings[1].capture == 'none', 'summary exposed extra configuration');
check(!access(reader, 'uci', 'spike', 'read'), 'reader can retrieve credential-bearing UCI');
check(!access(reader, 'ubus', 'service', 'list'), 'reader can retrieve process command lines');
check(denied(reader, 'uci', 'get', { config: 'spike' }), 'raw UCI was not denied');
check(rpc(writer, 'uci', 'get', { config: 'spike' })[0] == 0, 'writer lost UCI read access');
check(access(writer, 'uci', 'spike', 'write'), 'writer lost UCI write access');
const before = readfile(jail + '/tmp/api-calls');
const invalid = rpc(reader, 'luci.spike', 'group_test_task', { id: '../modules' });
check(invalid[0] == 0 && invalid[1].ok == false, 'task path traversal not rejected');
check(readfile(jail + '/tmp/api-calls') == before, 'invalid task ID reached API');
function administrator_call(method, args) {
	const result = rpc(writer, 'luci.spike', method, args);
	check(result[0] == 0 && result[1].ok == true, 'administrator operation failed: ' + method + ': ' + sprintf('%J', result));
	return result[1];
}
administrator_call('stop_now', {});
const updates = administrator_call('update_status', {});
administrator_call('check_updates', {});
for (let product in ['core', 'luci', 'apply']) {
	check(updates[product].prepared == '1.2.3', 'prepared version missing: ' + product);
	administrator_call(product + '_prepare', { version: '1.2.3' });
	administrator_call(product + '_install', { version: '1.2.3' });
	administrator_call(product + '_rollback', {});
}
administrator_call('write_profile', { name: 'mock.conf', content: '[General]\n' });
const calls = readfile(jail + '/tmp/apply-calls') || '';
check(index(calls, 'submit stop') >= 0, 'stop did not reach worker');
check(index(calls, 'submit check-updates') >= 0, 'update check did not reach worker');
for (let product in ['core', 'luci', 'apply']) {
	for (let step in ['prepare 1.2.3', 'install prepared:1.2.3', 'rollback'])
		check(index(calls, 'submit ' + product + '-' + step) >= 0, 'missing update operation: ' + step);
}
check(stat(jail + '/run/spike/apply/operations/123-456/input.ready') != null, 'profile write did not stage input');
print('HTTP permission denial, actual read forwarding, secret isolation and administrator mutations passed\n');
