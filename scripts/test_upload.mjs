import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
  const recipeText = readFileSync(join(project, 'spike/Makefile'), 'utf8');
  const revision = recipeText.match(/^SPIKE_CORE_REVISION:=([a-f0-9]{40})$/m)?.[1];
  assert.ok(revision);
  assert.doesNotMatch(recipeText, /beta\.1|^SPIKE_SHA256_\S+:=$/m);
  const workflow = readFileSync(join(root, '.github/workflows/openwrt-packages.yml'), 'utf8');
  const releaseWorkflow = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
  for (const jobs of [workflow, releaseWorkflow]) {
    const runners = [...jobs.matchAll(/^ +runs-on: (.+)$/gm)];
    assert.ok(runners.length > 0);
    for (const [, label] of runners) assert.equal(label, 'ubuntu-24.04');
  }
  assert.match(workflow.split('      - name: Validate requested release')[0], /fetch-depth: 0/);
  assert.match(workflow, /ref: \$\{\{ steps.pin.outputs.revision \}\}/);
  assert.match(workflow, /rev-parse HEAD/);
  assert.match(workflow, /from scripts\.release_version import command, resolve/);
  assert.match(workflow, /export SPIKE_RELEASE_VERSION\s+SPIKE_TARGET=/);
  assert.match(workflow, /\.\/scripts\/cross-build\.sh/);
  assert.match(workflow, /sha256sum spike spike-apply/);
  assert.match(workflow, /SPIKE_CORE_SHA256="\$CORE_SHA256" SPIKE_APPLY_SHA256="\$APPLY_SHA256"/);
  assert.doesNotMatch(workflow, /gh release download/);
  const mockCore = join(temp, 'mock-core');
  write(mockCore, `#!/bin/sh
if [ "$1" = --version ]; then
  echo 'spike 0.1.0 (${revision.slice(0, 8)})'
elif [ "$1" = api-info ]; then
  echo '{"ok":true,"minimum_supported_api_version":1,"api_version":1,"features":{"local_client_config":1,"runtime_precondition":1,"client_policy_read_lease":1}}'
else
  [ "$7" = check ] && [ "$8" = -f ] && [ -f "$9" ] && [ "\${10}" = --compat ] || exit 1
  echo '{"parsed":true,"validation_warnings":[]}'
fi
`, 0o755);
  const mockApply = join(temp, 'spike-apply');
  write(mockApply, `#!/bin/sh
set -e
if [ "$1" = profile-text ]; then
  grep -q MATCH,DIRECT "$2" || exit 2
  printf '[Rule]\\nFINAL,DIRECT\\n' > "$3"
elif [ "$1" = update-status ]; then
  echo '{"ok":true,"core":{"prepared":""},"luci":{"prepared":""},"apply":{"prepared":"","installed":"0.1.0"}}'
elif [ "$1" = --version ]; then
  echo 'spike-apply 0.1.0 (${revision.slice(0, 8)})'
elif [ "$1" = coordinator-info ]; then
  echo '{"ok":true,"coordinator_api":1,"version":"0.1.0"}'
elif [ "$1" = activate-coordinator ]; then
  if [ -n "$MOCK_ATTEMPTS" ]; then
    attempt=$(cat "$MOCK_ATTEMPTS")
    attempt=$((attempt + 1))
    printf '%s\n' "$attempt" > "$MOCK_ATTEMPTS"
    if [ "$attempt" -le "$MOCK_BUSY_ATTEMPTS" ]; then exit 3; fi
  fi
  [ -z "$MOCK_ACTIVATION_STATUS" ] || exit "$MOCK_ACTIVATION_STATUS"
  cp -p "$0" "$2"
else
  printf 'rust coordinator\n'
fi
`, 0o755);
  const mockCompiler = join(temp, 'mock-po2lmo');
  write(mockCompiler, '#!/bin/sh\n[ -s "$1" ] || exit 1\nprintf mock-language-pack > "$2"\n', 0o755);
  write(join(bin, 'ssh'), `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(process.env.UPLOAD_SSH_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
if (process.env.UPLOAD_FAIL_FLOCK && process.argv.at(-1).includes('command -v flock')) process.exit(1);
if (process.env.UPLOAD_NO_FLOCK === '1' && process.argv.at(-1).includes('command -v flock')) process.exit(1);
if (process.env.UPLOAD_NO_JSHN === '1' && process.argv.at(-1).includes('command -v jshn')) process.exit(1);
if (process.env.UPLOAD_NO_RSYNC === '1' && process.argv.at(-1).includes('command -v rsync')) process.exit(1);
if (process.env.UPLOAD_ACTIVATION_STATUS && process.argv.at(-1).includes('activate-coordinator')) {
  console.error('error: Spike coordinator activation refused');
  process.exit(Number(process.env.UPLOAD_ACTIVATION_STATUS));
}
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
  assert.throws(() => execFileSync('sh', [join(project, 'scripts/upload.sh')], {
    env: { ...env, SPIKE_PROXY: '-oProxyCommand=bad' }, stdio: 'pipe',
  }), 'leading-dash SPIKE_PROXY must abort locally');
  assert(!existsSync(sshLog));
  assert.throws(() => execFileSync('sh', [join(project, 'scripts/upload.sh')], {
    env: { ...env, SPIKE_APPLY_BIN: join(temp, 'missing-coordinator') }, stdio: 'pipe',
  }), 'a missing coordinator must abort locally');
  assert(!existsSync(sshLog));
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
  const pair = join(temp, 'pair');
  mkdirSync(pair);
  cpSync(mockCore, join(pair, 'spike'));
  cpSync(mockApply, join(pair, 'spike-apply'));
  write(join(sdk, 'rules.mk'), '');
  write(join(sdk, 'include/package.mk'), `
INSTALL_DIR = mkdir -p
INSTALL_BIN = install -m 0755
INSTALL_DATA = install -m 0644
INSTALL_CONF = install -m 0600
CP = cp
TAR = tar
.PHONY: fixture-install fixture-prepare
fixture-install:
\t$(call Package/spike/install,$(DESTDIR))
fixture-prepare:
\t$(call Build/Prepare)
`);
  execFileSync('make', [
    '-f', 'Makefile', 'fixture-install', `TOPDIR=${sdk}`, `INCLUDE_DIR=${sdk}/include`,
    `PKG_BUILD_DIR=${pair}`, `DESTDIR=${packaged}`,
  ], { cwd: join(project, 'spike'), stdio: 'pipe' });
  // luci.mk installs htdocs into /www and root into / without filtering.
  cpSync(join(project, 'luci-app-spike/htdocs'), join(packaged, 'www'), { recursive: true });
  cpSync(join(project, 'luci-app-spike/root'), packaged, { recursive: true });
  write(join(sdk, 'feeds/luci/luci.mk'), `
INSTALL_DIR = mkdir -p
fixture-luci-prepare:
\t$(call Build/Prepare/luci-app-spike)
`);
  execFileSync('make', [
    '-f', 'Makefile', 'fixture-luci-prepare', `TOPDIR=${sdk}`, `PKG_BUILD_DIR=${sdk}`,
  ], { cwd: join(project, 'luci-app-spike'), stdio: 'pipe' });
  const marker = 'usr/share/spike/luci-version';
  const localVersion = readFileSync(join(sdk, 'root', marker), 'utf8');
  assert.equal(localVersion, readFileSync(join(project, 'luci-app-spike/VERSION'), 'utf8').trim() + '-local\n');
  write(join(packaged, marker), localVersion);
  const menu = 'usr/share/luci/menu.d/luci-app-spike.json';
  cpSync(join(sdk, 'root', menu), join(packaged, menu));
  // luci.mk compiles the PO catalog during package builds.
  write(join(packaged, 'usr/lib/lua/luci/i18n/spike.zh-cn.lmo'), 'mock-language-pack');
  assert.equal(statSync(join(stage, 'usr/lib/lua/luci/i18n/spike.zh-cn.lmo')).mode & 0o777, 0o644);
  const packageOnly = new Set([
    // These are package-install hooks, not runtime dependencies. Upload must
    // not queue them for a later boot or execute UCI migrations implicitly.
    'etc/uci-defaults/99_spike', 'etc/uci-defaults/80_luci-spike',
  ]);
  const uploadPath = path => ({
    'etc/config/spike': 'etc/spike/spike.config.default',
    'usr/bin/spike': 'usr/bin/spike.next',
    'usr/libexec/spike-apply': 'usr/libexec/spike-apply.next',
  })[path] ?? path;
  const expected = files(packaged).filter(path => !packageOnly.has(path)).map(uploadPath).sort();
  assert.deepEqual(files(stage), expected, 'upload and package runtime assets differ');
  for (const path of files(packaged)) {
    if (packageOnly.has(path)) continue;
    const uploaded = uploadPath(path);
    assert.deepEqual(readFileSync(join(stage, uploaded)), readFileSync(join(packaged, path)), path);
    if (statSync(join(packaged, path)).mode & 0o111) {
      assert.equal(statSync(join(stage, uploaded)).mode & 0o777, 0o755, `${path} must be executable`);
    }
  }
  const resources = join(stage, 'www/luci-static/resources');
  const { action } = JSON.parse(readFileSync(join(stage, menu)))['admin/services/spike/status'];
  assert.equal(action.path, 'spike/entry');
  assert.match(action.spike_revision, /^[0-9a-f]{16}$/);
  const L = { env: { resource_version: 'mock-luci', nodespec: { action } } };
  const ui = { async instantiateView(path) {
    assert.equal(path, 'spike/status');
    await Promise.resolve();
    assert.equal(L.env.resource_version, 'mock-luci-spike-' + action.spike_revision);
  } };
  const viewEntry = new Function('L', 'view', 'ui', readFileSync(join(resources, 'view/spike/entry.js'), 'utf8'))(
    L, { extend: value => value }, ui);
  await viewEntry.__init__();
  assert.equal(L.env.resource_version, 'mock-luci');
  ui.instantiateView = async () => { throw new Error('mock-error'); };
  await assert.rejects(viewEntry.__init__(), /mock-error/);
  assert.equal(L.env.resource_version, 'mock-luci');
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
    assert(statSync(join(stage, uploadPath(match[1].slice(1)))).mode & 0o111, `${variable} is not executable`);
  }
  const ssh = readFileSync(sshLog, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(ssh.length, 5);
  assert(ssh[0].at(-1).includes('command -v flock'), 'dependency check must precede transfer');
  assert(ssh[1].at(-1).includes('command -v jshn'), 'JSON dependency check must precede transfer');
  assert(ssh[2].at(-1).includes('command -v rsync'), 'rsync probe must precede transfer');
  const postUpload = ssh.at(-1).at(-1);
  assert.match(postUpload, /spike-apply\.pkg activate-coordinator \/usr\/libexec\/spike-apply\.active; then\s+mv -f \/usr\/libexec\/spike-apply\.next \/usr\/libexec\/spike-apply/);
  assert.match(postUpload, /exit "\$code"/, 'an activation refusal must fail the upload');
  assert.match(
    postUpload,
    /^chmod 0700 \/etc\/spike\/cache \/etc\/spike\/control \/var\/lib\/spike \/run\/spike \/run\/spike\/apply$/m,
    'private state directories must be chmod 0700',
  );
  assert.match(
    postUpload,
    /\/etc\/init\.d\/rpcd restart[\s\S]*ubus list luci\.spike[\s\S]*ubus call luci\.spike version/,
    'post-upload must wait for luci.spike ubus registration before calling version',
  );
  assert.match(
    postUpload,
    /activate-coordinator[\s\S]*\nfi\nif ! \/usr\/libexec\/spike-state-migrate; then\n/,
    'state migration must run after coordinator activation succeeds',
  );
  assert.match(
    postUpload,
    /spike-state-migrate; then\n\techo "error: [^\n]*" >&2\n\texit 1\nfi\nmv -f \/usr\/bin\/spike\.next \/usr\/bin\/spike\n/,
    'a failed migration must stop with a message before the core binary is replaced',
  );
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

  const blocked = spawnSync('sh', [join(project, 'scripts/upload.sh')], {
    env: { ...env, UPLOAD_ACTIVATION_STATUS: '4',
      UPLOAD_STAGE: join(temp, 'blocked-stage'), UPLOAD_TRANSFER_LOG: join(temp, 'blocked-transfer') },
    encoding: 'utf8',
  });
  assert.equal(blocked.status, 4);
  assert.match(blocked.stderr, /activation refused/);
  assert(!blocked.stdout.split('\n').includes('done'));

  const download = join(temp, 'download');
  const release = 'spike-v1.2.3-aarch64-unknown-linux-musl';
  write(join(bin, 'readelf'), '#!/bin/sh\nprintf "Machine: %s\\n%s\\n" "$MOCK_MACHINE" "$MOCK_LINK"\n', 0o755);
  for (const arch of ['aarch64', 'x86_64'])
    write(join(bin, 'qemu-' + arch), '#!/bin/sh\nexec "$@"\n', 0o755);
  const archive = join(download, release + '.tar.gz');
  const prepared = join(temp, 'prepared');
  mkdirSync(download);
  cpSync(pair, join(temp, release), { recursive: true });
  const makePrepare = (...args) => spawnSync('make', [
    '-f', 'Makefile', 'fixture-prepare', `TOPDIR=${sdk}`, `INCLUDE_DIR=${sdk}/include`,
    `PKG_BUILD_DIR=${prepared}`, `DL_DIR=${download}`, 'ARCH=aarch64',
    `MKHASH=${join(bin, 'mock-hash')}`, ...args,
  ], { cwd: join(project, 'spike'), encoding: 'utf8', env: { ...env, MOCK_MACHINE: 'AArch64' } });
  write(join(bin, 'mock-hash'), `#!${process.execPath}
const fs = require('node:fs');
console.log(require('node:crypto').createHash('sha256').update(fs.readFileSync(process.argv[3])).digest('hex'));
`, 0o755);
  const prepareArchive = (members = [release]) => {
    execFileSync('tar', ['-czf', archive, '-C', temp, ...members]);
    return 'SPIKE_SHA256=' + createHash('sha256').update(readFileSync(archive)).digest('hex');
  };
  assert.notEqual(makePrepare().status, 0, 'no implicit download without an explicit version and hash');
  assert.notEqual(makePrepare('SPIKE_VERSION=1.2.3', prepareArchive([release + '/spike'])).status, 0);
  const archiveHash = prepareArchive();
  assert.notEqual(makePrepare(archiveHash).status, 0, 'the archive name must be explicit');
  assert.notEqual(makePrepare('SPIKE_VERSION=1.2.3', 'SPIKE_SHA256=' + '0'.repeat(64)).status, 0);
  const build = makePrepare('SPIKE_VERSION=1.2.3', archiveHash);
  assert.equal(build.status, 0, build.stderr);
  assert.deepEqual(readFileSync(join(prepared, 'spike-apply')), readFileSync(mockApply));
  assert.notEqual(makePrepare(`SPIKE_LOCAL_BIN=${mockCore}`, 'SPIKE_LOCAL_APPLY_BIN=/missing-spike-apply').status, 0);

  const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');
  const local = [`SPIKE_LOCAL_BIN=${mockCore}`, `SPIKE_LOCAL_APPLY_BIN=${mockApply}`];
  const hashes = [`SPIKE_CORE_SHA256=${digest(mockCore)}`, `SPIKE_APPLY_SHA256=${digest(mockApply)}`];
  const paired = makePrepare(...local, ...hashes);
  assert.equal(paired.status, 0, paired.stderr);
  assert.equal(makePrepare(...local).status, 0, 'trusted local development builds can use their own revision');
  for (const [extra, message] of [
    [[hashes[0]], /missing or invalid spike-apply digest/],
    [[hashes[0], 'SPIKE_APPLY_SHA256=' + '0'.repeat(64)], /checksum mismatch/],
    [['SPIKE_CORE_SHA256=' + '0'.repeat(64), hashes[1]], /checksum mismatch/],
    [[...hashes, 'SPIKE_CORE_REVISION=' + 'a'.repeat(40)], /version differs/],
    [['MOCK_LINK=INTERP'], /must be static/],
    [['MOCK_LINK=(NEEDED)'], /must be static/],
    [['ARCH=x86_64'], /wrong machine type/],
    [['MOCK_MACHINE=Advanced Micro Devices X86-64'], /wrong machine type/],
  ]) {
    const rejected = makePrepare(...local, ...extra);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, message);
  }
  const x86 = makePrepare(...local, ...hashes, 'ARCH=x86_64', 'MOCK_MACHINE=Advanced Micro Devices X86-64');
  assert.equal(x86.status, 0, x86.stderr);
  const obsolete = join(temp, 'old-apply');
  write(obsolete, '#!/bin/sh\nexit 0\n', 0o755);
  const oldApply = makePrepare(local[0], `SPIKE_LOCAL_APPLY_BIN=${obsolete}`);
  assert.notEqual(oldApply.status, 0);
  write(obsolete, readFileSync(mockApply, 'utf8').replace('"luci":{"prepared":""}', '"luci":{}'), 0o755);
  const missingUpdates = makePrepare(local[0], `SPIKE_LOCAL_APPLY_BIN=${obsolete}`);
  assert.notEqual(missingUpdates.status, 0);
  assert.match(missingUpdates.stderr, /lacks staged Core and LuCI updates/);
  write(obsolete, readFileSync(mockApply, 'utf8').replace('"apply":{', '"other":{'), 0o755);
  const noSelfUpdate = makePrepare(local[0], `SPIKE_LOCAL_APPLY_BIN=${obsolete}`);
  assert.notEqual(noSelfUpdate.status, 0);
  assert.match(noSelfUpdate.stderr, /lacks staged self-updates/);
  write(obsolete, readFileSync(mockApply, 'utf8').replace('"coordinator_api":1', '"coordinator_api":2'), 0o755);
  const wrongProtocol = makePrepare(local[0], `SPIKE_LOCAL_APPLY_BIN=${obsolete}`);
  assert.notEqual(wrongProtocol.status, 0);
  assert.match(wrongProtocol.stderr, /lacks update protocol v1/);
  assert.match(oldApply.stderr, /profile-text/);
  const oldCore = join(temp, 'old-core');
  write(oldCore, readFileSync(mockCore, 'utf8').replace(',"validation_warnings":[]', ''), 0o755);
  const oldCheck = makePrepare(`SPIKE_LOCAL_BIN=${oldCore}`, local[1]);
  assert.notEqual(oldCheck.status, 0);
  assert.match(oldCheck.stderr, /structured profile validation/);
  write(oldCore, readFileSync(mockCore, 'utf8').replace('"runtime_precondition":1', '"runtime_precondition":0'), 0o755);
  assert.match(makePrepare(`SPIKE_LOCAL_BIN=${oldCore}`, local[1]).stderr, /lacks runtime_precondition/);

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

  const recipe = readFileSync(join(project, 'spike/Makefile'), 'utf8');
  const hook = name => recipe.split(`define Package/spike/${name}\n`)[1]
    .split('\nendef')[0].replaceAll('$$', '$');
  const entry = join(packaged, 'usr/libexec/spike-apply');
  const launcher = readFileSync(entry);
  rmSync(entry);
  write(entry, '#!/bin/sh\nprintf "legacy coordinator\\n"\n', 0o755);
  execFileSync('sh', ['-c', hook('preinst')], {
    env: { ...env, IPKG_INSTROOT: packaged },
  });
  writeFileSync(entry, launcher);
  assert.equal(execFileSync(entry, ['status'], { encoding: 'utf8' }).trim(), 'legacy coordinator');
  const activation = hook('postinst').split('\n[ -n "${IPKG_INSTROOT}" ] || {')[0];
  const live = activation.replaceAll('/usr/libexec', join(packaged, 'usr/libexec'));
  const delays = join(temp, 'activation-delays');
  const attempts = join(temp, 'activation-attempts');
  write(join(bin, 'sleep'), '#!/bin/sh\nprintf "%s\\n" "$1" >> "$MOCK_DELAYS"\n', 0o755);
  const activationEnv = { ...env, IPKG_INSTROOT: '', MOCK_DELAYS: delays, MOCK_ATTEMPTS: attempts };
  for (const code of [3, 4]) {
    writeFileSync(attempts, '0\n');
    writeFileSync(delays, '');
    const refused = spawnSync('sh', ['-c', live], {
      env: { ...activationEnv, MOCK_BUSY_ATTEMPTS: '0', MOCK_ACTIVATION_STATUS: String(code) },
      encoding: 'utf8',
    });
    assert.equal(refused.status, code);
    assert.match(refused.stderr, /activation refused/);
    assert.equal(execFileSync(entry, ['status'], { encoding: 'utf8' }).trim(), 'legacy coordinator');
    assert.equal(readFileSync(attempts, 'utf8').trim(), code === 3 ? '61' : '1');
    assert.equal(readFileSync(delays, 'utf8'), code === 3 ? '1\n'.repeat(60) : '');
  }
  writeFileSync(attempts, '0\n');
  writeFileSync(delays, '');
  execFileSync('sh', ['-c', live], {
    env: { ...activationEnv, MOCK_BUSY_ATTEMPTS: '3', MOCK_ACTIVATION_STATUS: '' },
  });
  assert.equal(readFileSync(attempts, 'utf8').trim(), '4');
  assert.equal(readFileSync(delays, 'utf8'), '1\n'.repeat(3));
  assert.equal(execFileSync(entry, ['status'], { encoding: 'utf8' }).trim(), 'rust coordinator');
  // Image construction installs the packaged image without running its binary.
  execFileSync('sh', ['-c', hook('postinst')], {
    env: { ...env, IPKG_INSTROOT: packaged, MOCK_ACTIVATION_STATUS: '3' },
  });
  assert.equal(execFileSync(entry, ['status'], { encoding: 'utf8' }).trim(), 'rust coordinator');
  console.log(`upload staging: ${expected.length} package assets, imports, commands, modes and cleanup passed`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
