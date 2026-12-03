/** Bounded installed-Electron launcher; collects JSON without inheriting a model request chain. */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [executable, install, output, ...args] = process.argv.slice(2);
if (!executable || !install || !output) throw new Error('Usage: node bench/run-governor-soak.mjs <Desktop.exe> <app.asar> <output.json>');
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_INSTALL_DIR: install,
  DSH_HOST_ANCHOR: join(install, 'package.json') };
delete env.NODE_OPTIONS;
const result = spawnSync(executable, ['--max-old-space-size=512', 'bench/governor-soak.mjs', '--large', ...args], {
  cwd: process.cwd(), env, encoding: 'utf8', timeout: 70000, maxBuffer: 8 * 1048576, windowsHide: true,
});
if (result.error || result.status !== 0) {
  process.stdout.write(result.stdout ?? ''); process.stderr.write(result.stderr ?? '');
  throw result.error ?? new Error(`Benchmark exited ${result.status}`);
}
const summary = JSON.parse(result.stdout.trim());
writeFileSync(output, JSON.stringify(summary, null, 2) + '\n');
const { rounds, memory, ...compact } = summary;
console.log(JSON.stringify({ ...compact, memory: { ...memory, samples: undefined } }, null, 2));
