import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resources, translate } from './i18n_fixture.mjs';

let chinese = true;
globalThis._ = (source, context) => chinese ? translate(source, context) : source;
const source = readFileSync(new URL('tools/spike.js', resources), 'utf8');
const spike = new Function('baseclass', 'rpc', source)(
  { extend: value => value }, { declare: () => async () => ({}) },
);
const failure = (phase, message) => spike.operationFailure({ result: 'failed', phase, message }, 'mock-fallback');
const restored = 'the previous Core was restored, but Spike did not become ready';
const deadline = 'Spike did not become ready before the deadline';
const uci = 'LuCI restored the previous UCI configuration; the runtime was not changed';
const finalize = 'The configuration was applied but subscription state finalization failed; recovery data was retained';
const cases = [
  ['Coordinator recovery is required', '请先完成待处理的恢复操作，再更改 spike-apply。'],
  ['Core recovery is pending; run spike-apply submit core-rollback', '请先回退中断的 Core 更新，再继续操作。'],
  ['LuCI recovery is pending; run spike-apply submit luci-rollback', '请先恢复中断的 LuCI 更新，再继续操作。'],
  ['configuration recovery is pending; run spike-apply submit config-recover', '请先恢复中断的配置变更，再继续操作。'],
  ['Profile recovery is pending; run spike-apply submit profile-recover before another transition', '请先恢复中断的 Profile 变更，再继续操作。'],
  ['No rollback Core is available', '没有可回退的 Core 版本。'],
  ['LuCI rollback is unavailable', '没有可用于回退的 LuCI 版本。'],
  ['Coordinator rollback is unavailable', '没有可用于回退的 spike-apply 版本。'],
  ['The rollback Core is not executable', '无法运行用于回退的 Core。'],
  ['Core installed successfully: spike 0.1.0 (mock-build)', 'Core 安装成功 (0.1.0)'],
  ['Core installed successfully: spike 0.1.0-beta.2 (mock-build)', 'Core 安装成功 (0.1.0-beta.2)'],
  ['Core rolled back successfully: spike 0.1.0-20261231195900-1234abcd (1234abcd)', 'Core 已成功回退 (0.1.0-20261231195900-1234abcd)'],
  ['Core installed successfully: mock-secret https://example.test/', 'Core 安装成功'],
  ['Core rolled back successfully: spike 0.1.0 (mock-secret)', 'Core 已成功回退 (0.1.0)'],
  ['The previous Core was restored, but Spike did not become ready', '已恢复到之前的 Core 版本，但 Spike 尚未就绪。'],
  ['The interrupted Core transition was recovered, but Spike did not start', 'Core 恢复已完成，但 Spike 未能启动。'],
  ['Core recovery failed; its recovery copy was retained', 'Core 恢复失败，已保留恢复副本。'],
  [deadline + '; ' + restored, '等待 Spike 就绪超时。已恢复到之前的 Core 版本，但 Spike 尚未就绪。'],
  ['mock-secret; ' + restored, '已恢复到之前的 Core 版本，但 Spike 尚未就绪。'],
  ['Spike exited before readiness (exit code 2); the previous Core was restored', 'Spike 在就绪前退出（退出码 2）。已恢复到之前的 Core 版本。'],
  ['Candidate Core could not start; Core rollback failed', '新 Core 无法启动。Core 回退失败。'],
  ['Candidate Core preflight failed; the runtime was not changed', '核心预检失败，Spike 未发生变化。'],
  [uci, 'LuCI 已恢复之前的 UCI 配置，运行时未变更。'],
  ['The LuCI UCI apply was not completed; the runtime was not changed', 'LuCI 未完成 UCI 配置应用，运行时未变更。'],
  ['Preparing configuration recovery failed; the runtime was not changed', '无法准备配置恢复，运行时未变更。'],
  ['Recording configuration mutation intent failed; the runtime was not changed', '无法记录计划中的配置变更，运行时未变更。'],
  ['mock-secret; the runtime was not changed', '运行时未变更。'],
  ['The runtime was not changed.', '运行时未变更。'],
  ['runtime changed', '运行时已变更，请刷新状态后重试。'],
  ['No previous subscription Profile is available', '没有可回退的订阅 Profile。'],
  ['The previous subscription Profile is invalid', '原有订阅 Profile 无效。'],
  ['Subscription download failed; the previous Profile and cache were retained', '订阅下载失败，已保留原有 Profile 和缓存。'],
  [finalize, '配置已应用，但订阅收尾失败。已保留恢复数据。'],
];
for (const [wire, expected] of cases)
  assert.equal(spike.messageText(wire, 'mock-fallback'), expected, wire);

// Notifications must retain recovery details without trusting an unconfirmed operation.
assert.equal(failure('rolled_back', uci), spike.messageText(uci));
assert.equal(failure('finalize_failed', finalize), spike.messageText(finalize));
assert.equal(failure('rollback_failed', 'Installing the subscription Profile failed; Profile rollback failed'),
  '无法安装订阅 Profile。Profile 回退失败。');
assert.equal(failure('rollback_failed', 'mock-secret'), '操作和自动回滚均失败，请查看可用的恢复选项。');
assert.equal(spike.operationFailure({ result: 'unconfirmed', message: uci, operation_id: 'mock-id' }),
  '操作 mock-id 的结果尚未确认，请先查看操作历史再重试。');
assert.equal(spike.messageText('Spike exited before readiness (exit code mock-secret)', 'mock-fallback'), 'mock-fallback');
chinese = false;
assert.equal(spike.messageText(deadline + '; ' + restored),
  'Timed out waiting for Spike to become ready. The previous Core was restored, but Spike is not ready.');
assert.equal(failure('rolled_back', uci), 'LuCI restored the previous UCI configuration. The runtime was not changed.');
assert.equal(spike.messageText('Core installed successfully: spike 0.1.0 (mock-build)'), 'Core installed successfully (0.1.0)');
console.log('apply messages: %d worker cases, recovery notifications and English fallbacks passed', cases.length);
