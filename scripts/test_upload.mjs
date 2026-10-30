import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(join(tmpdir(), 'spike-upload-test-'));
function write(path, content, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode });
}
function files(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const name = join(prefix, entry.name);
    return entry.isDirectory() ? files(join(directory, entry.name), name) : [name];
  }).sort();
}

try {
  // Run the real uploader, but both transport executables are local fixtures.
  // No command supplied to the SSH stub is ever executed.
  const project = join(temp, 'source');
  cpSync(join(root, 'spike'), join(project, 'spike'), {
    recursive: true, filter: path => path !== join(root, 'spike/files/bin'),
  });
  cpSync(join(root, 'luci-app-spike'), join(project, 'luci-app-spike'), { recursive: true });
  const uploader = process.env.UPLOAD_BASELINE_REF
    ? execFileSync('git', ['show', `${process.env.UPLOAD_BASELINE_REF}:scripts/upload.sh`], { cwd: root })
    : readFileSync(join(root, 'scripts/upload.sh'));
  write(join(project, 'scripts/upload.sh'), uploader);
  const bin = join(temp, 'bin');
  const stage = join(temp, 'uploaded');
  const sshLog = join(temp, 'ssh.log');
  const transferLog = join(temp, 'transfer.json');
  const mockCore = join(temp, 'mock-core');
  write(mockCore, '#!/bin/sh\nexit 0\n', 0o755);
  const mockCompiler = join(temp, 'mock-po2lmo');
  write(mockCompiler, '#!/bin/sh\n[ -s "$1" ] || exit 1\nprintf mock-language-pack > "$2"\n', 0o755);
  write(join(bin, 'ssh'), `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(process.env.UPLOAD_SSH_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
if (process.env.UPLOAD_FAIL_FLOCK && process.argv.at(-1).includes('command -v flock')) process.exit(1);
if (process.env.UPLOAD_NO_FLOCK === '1' && process.argv.at(-1).includes('command -v flock')) process.exit(1);
if (process.env.UPLOAD_NO_JSHN === '1' && process.argv.at(-1).includes('command -v jshn')) process.exit(1);
if (process.env.UPLOAD_NO_RSYNC === '1' && process.argv.at(-1).includes('command -v rsync')) process.exit(1);
if (process.argv.at(-1) === 'tar -xof - -C /') {
  fs.mkdirSync(process.env.UPLOAD_STAGE);
  require('node:child_process').execFileSync('tar', ['-xof', '-', '-C', process.env.UPLOAD_STAGE], { stdio: 'inherit' });
}
`, 0o755);
  write(join(bin, 'rsync'), `#!${process.execPath}
const assert = require('node:assert/strict');
const fs = require('node:fs');
const cp = require('node:child_process');
const args = process.argv.slice(2);
assert.equal(args.at(-1), 'mock-user@openwrt.example.test:/');
assert(!args.some(arg => arg.startsWith('--delete')));
assert(!fs.existsSync(process.env.UPLOAD_STAGE));
fs.cpSync(args.at(-2), process.env.UPLOAD_STAGE, { recursive: true });
fs.writeFileSync(process.env.UPLOAD_TRANSFER_LOG, JSON.stringify(args));
cp.execFileSync(args[args.indexOf('-e') + 1], ['mock-user@openwrt.example.test', 'mock-transfer']);
`, 0o755);
  const env = {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: temp,
    SPIKE_HOST: 'mock-user@openwrt.example.test', SPIKE_PROXY: '', SPIKE_BIN: mockCore,
    PO2LMO: mockCompiler,
    UPLOAD_STAGE: stage, UPLOAD_SSH_LOG: sshLog, UPLOAD_TRANSFER_LOG: transferLog,
  };
  for (const compiler of [join(temp, 'missing-po2lmo'), '/usr/bin/false']) {
    assert.throws(() => execFileSync('sh', [join(project, 'scripts/upload.sh')], {
      env: { ...env, PO2LMO: compiler }, stdio: 'pipe',
    }), 'a missing compiler or failed catalog must abort locally');
    assert(!existsSync(stage), 'language compilation failure must not transfer files');
    assert(!existsSync(sshLog), 'language compilation must precede SSH');
  }
  assert.throws(() => execFileSync('sh', [join(project, 'scripts/upload.sh')], {
    env: { ...env, UPLOAD_NO_FLOCK: '1' }, stdio: 'pipe',
  }), 'missing dependency must abort before copying runtime files');
  assert(!existsSync(stage), 'missing flock must not leave a partial deployment');
  rmSync(sshLog);
  assert.throws(() => execFileSync('sh', [join(project, 'scripts/upload.sh')], {
    env: { ...env, UPLOAD_NO_JSHN: '1' }, stdio: 'pipe',
  }), 'missing JSON writer must abort before copying runtime files');
  assert(!existsSync(stage), 'missing jshn must not leave a partial deployment');
  rmSync(sshLog);
  execFileSync('sh', [join(project, 'scripts/upload.sh')], { env, stdio: 'pipe' });
  assert(existsSync(join(stage, 'usr/libexec/spike-gateway-guard')), 'gateway guard missing from fresh upload');
  assert(existsSync(join(stage, 'www/luci-static/resources/tools/spike_provider_refresh.js')), 'provider refresh helper missing from fresh upload');
  assert(existsSync(join(stage, 'www/luci-static/resources/tools/spike_tasks.js')), 'task helper missing from fresh upload');

  // Execute the actual package install recipe with host install tools. Empty
  // SDK includes avoid build/download/postinst or any host configuration writes.
  const sdk = join(temp, 'sdk');
  const packaged = join(temp, 'packaged');
  write(join(sdk, 'rules.mk'), '');
  write(join(sdk, 'include/package.mk'), `
INSTALL_DIR = mkdir -p
INSTALL_BIN = install -m 0755
INSTALL_DATA = install -m 0644
INSTALL_CONF = install -m 0600
.PHONY: fixture-install
fixture-install:
\t$(call Package/spike/install,$(DESTDIR))
`);
  execFileSync('make', [
    '-f', 'Makefile', 'fixture-install', `TOPDIR=${sdk}`, `INCLUDE_DIR=${sdk}/include`,
    `PKG_BUILD_DIR=${stage}/usr/bin`, `DESTDIR=${packaged}`,
  ], { cwd: join(project, 'spike'), stdio: 'pipe' });
  // luci.mk installs htdocs into /www and root into / without filtering.
  cpSync(join(project, 'luci-app-spike/htdocs'), join(packaged, 'www'), { recursive: true });
  cpSync(join(project, 'luci-app-spike/root'), packaged, { recursive: true });
  // luci.mk compiles the PO catalog during package builds.
  write(join(packaged, 'usr/lib/lua/luci/i18n/spike.zh-cn.lmo'), 'mock-language-pack');
  assert.equal(statSync(join(stage, 'usr/lib/lua/luci/i18n/spike.zh-cn.lmo')).mode & 0o777, 0o644);
  const packageOnly = new Set([
    // These are package-install hooks, not runtime dependencies. Upload must
    // not queue them for a later boot or execute UCI migrations implicitly.
    'etc/uci-defaults/99_spike', 'etc/uci-defaults/80_luci-spike',
  ]);
  const expected = files(packaged).filter(path => !packageOnly.has(path)).map(path =>
    path === 'etc/config/spike' ? 'etc/spike/spike.config.default' : path,
  ).sort();
  assert.deepEqual(files(stage), expected, 'upload and package runtime assets differ');
  for (const path of files(packaged)) {
    if (packageOnly.has(path)) continue;
    const uploaded = path === 'etc/config/spike' ? 'etc/spike/spike.config.default' : path;
    assert.deepEqual(readFileSync(join(stage, uploaded)), readFileSync(join(packaged, path)), path);
    if (statSync(join(packaged, path)).mode & 0o111) {
      assert.equal(statSync(join(stage, uploaded)).mode & 0o777, 0o755, `${path} must be executable`);
    }
  }
  const resources = join(stage, 'www/luci-static/resources');
  for (const path of files(resources).filter(path => path.endsWith('.js'))) {
    const source = readFileSync(join(resources, path), 'utf8');
    for (const match of source.matchAll(/['"]require\s+((?:tools|view)\.spike[\w.]*)\b/g)) {
      assert(existsSync(join(resources, `${match[1].replaceAll('.', '/')}.js`)), `${path}: missing ${match[1]}`);
    }
  }
  const init = readFileSync(join(stage, 'etc/init.d/spike'), 'utf8');
  const commands = [...init.matchAll(/procd_set_param command "\$(\w+)"/g)];
  assert(commands.length >= 2, 'service and guard commands must be checked');
  for (const [, variable] of commands) {
    const match = init.match(new RegExp(`^${variable}="([^"]+)"`, 'm'));
    assert(match, `unresolved procd command ${variable}`);
    assert(statSync(join(stage, match[1])).mode & 0o111, `${variable} is not executable`);
  }
  const ssh = readFileSync(sshLog, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(ssh.length, 5);
  assert(ssh[0].at(-1).includes('command -v flock'), 'dependency check must precede transfer');
  assert(ssh[1].at(-1).includes('command -v jshn'), 'JSON dependency check must precede transfer');
  assert(ssh[2].at(-1).includes('command -v rsync'), 'rsync probe must precede transfer');
  const postUpload = ssh.at(-1).at(-1);
  for (const command of ['chown root:root', 'chmod 0755']) {
    assert(postUpload.split('\n').some(line => line.startsWith(command) && line.includes('/usr/libexec/spike-gateway-guard')));
  }
  assert.match(postUpload, /if \[ ! -f \/etc\/config\/spike \]/, 'existing UCI must be preserved');
  const transfer = JSON.parse(readFileSync(transferLog, 'utf8'));
  assert(!existsSync(transfer.at(-2)), 'temporary staging was not cleaned');
  assert(!existsSync(transfer[transfer.indexOf('-e') + 1]), 'SSH wrapper was not cleaned');
  const refusedTransfer = join(temp, 'refused-transfer.json');
  const refused = spawnSync('sh', [join(project, 'scripts/upload.sh')], {
    env: { ...env, UPLOAD_FAIL_FLOCK: '1', UPLOAD_TRANSFER_LOG: refusedTransfer,
      UPLOAD_STAGE: join(temp, 'refused-stage') },
    encoding: 'utf8',
  });
  assert.notEqual(refused.status, 0, 'missing flock must reject deployment');
  assert(!existsSync(refusedTransfer), 'missing flock must fail before rsync');

  // Stock OpenWrt has no rsync; the same files then arrive through tar.
  const tarStage = join(temp, 'tar-stage');
  const tarTransfer = join(temp, 'tar-transfer.json');
  execFileSync('sh', [join(project, 'scripts/upload.sh')], {
    env: { ...env, UPLOAD_NO_RSYNC: '1', UPLOAD_STAGE: tarStage, UPLOAD_TRANSFER_LOG: tarTransfer },
    stdio: 'pipe',
  });
  assert(!existsSync(tarTransfer), 'a router without rsync must not be sent rsync');
  assert.deepEqual(files(tarStage), files(stage), 'tar and rsync uploads differ');
  for (const path of files(stage)) {
    assert.deepEqual(readFileSync(join(tarStage, path)), readFileSync(join(stage, path)), path);
    assert.equal(statSync(join(tarStage, path)).mode & 0o777, statSync(join(stage, path)).mode & 0o777, path);
  }
  console.log(`upload staging: ${expected.length} package assets, imports, commands, modes and cleanup passed`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
