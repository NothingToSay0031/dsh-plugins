import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [executable, installDir, ...extra] = process.argv.slice(2);
assert.ok(executable && installDir && extra.length === 0,
  'Usage: npm run test:installed -- <absolute Desktop executable> <absolute app.asar path>');
assert.ok(path.isAbsolute(executable) && path.isAbsolute(installDir), 'Both paths must be absolute');
assert.ok(fs.statSync(executable).isFile(), 'Desktop executable must be a file');
assert.ok(fs.statSync(installDir).isFile(), 'Installation path must identify the app.asar file');
const cwd = fileURLToPath(new URL('../', import.meta.url));
const env = {
  ...process.env,
  ELECTRON_RUN_AS_NODE: '1',
  DSH_INSTALL_DIR: installDir,
  DSH_HOST_ANCHOR: path.join(installDir, 'package.json'),
};

function run(args) {
  const result = spawnSync(executable, ['--max-old-space-size=256', ...args], {
    cwd, env, encoding: 'utf8', windowsHide: true, timeout: 90000, maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error || result.signal || result.status !== 0) {
    process.stdout.write(result.stdout ?? '');
    process.stderr.write(result.stderr ?? '');
    assert.ifError(result.error);
    assert.equal(result.signal, null, 'Installed-runtime test process was terminated');
    assert.equal(result.status, 0, 'Installed-runtime test process failed');
  }
  return result.stdout;
}

const probe = `
  import assert from 'node:assert/strict';
  import { resolveDataSession, verifyDataSession } from ${JSON.stringify(new URL('../sessiondata-residency.mjs', import.meta.url).href)};
  assert.ok(process.versions.electron, 'The selected executable must provide the Desktop Electron runtime');
  const Session = resolveDataSession();
  assert.equal(typeof Session, 'function', 'Installed data-backed Session must resolve');
  assert.equal(verifyDataSession(Session), true, 'Installed SessionData must pass the detached residency behavior probe');
  console.log(JSON.stringify({ node: process.version, electron: process.versions.electron, sessionBehaviorVerified: true }));
`;
process.stdout.write(run(['--input-type=module', '-e', probe]));
const output = run(['--test', '--test-concurrency=1', '--test-timeout=60000', '--test-reporter=tap', 'test/*.test.mjs']);
const stats = Object.fromEntries([...output.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) ([0-9]+)\r?$/gm)]
  .map(([, key, value]) => [key, Number(value)]));
if (!(stats.tests > 0 && stats.pass === stats.tests && stats.fail + stats.cancelled + stats.skipped + stats.todo === 0)) {
  process.stdout.write(output);
  throw new Error('Installed-runtime validation requires every test to pass with no skips or cancellations');
}
console.log(JSON.stringify({ installedRuntimeTests: stats.tests, passed: stats.pass, failed: stats.fail, skipped: stats.skipped }));
