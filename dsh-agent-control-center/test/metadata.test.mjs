import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANAGED_PRESET_IDS } from '../preset-runtime.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const languageId = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;

test('control center exposes only its own root metadata and resources', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.name, '@local/dsh-agent-control-center');
  assert.equal(manifest.version, '0.9.0');
  const { default: yaml } = await import('../vendor/js-yaml.cjs');
  const patch = yaml.load(await readFile(path.join(root, 'cordis.patch.yml'), 'utf8'));
  assert.deepEqual(patch[0].insert.map(({ id, name }) => [id, name]), [
    ['agent-control-center', manifest.name],
  ]);
  // The bundle disables the shipped rows without carrying a config copy, so
  // removing the bundle makes the shipped definitions effective again.
  assert.deepEqual(patch.slice(1).map(row => [row.id, row.disabled]), MANAGED_PRESET_IDS.map(id => [`preset-${id}`, true]));
  for (const row of patch.slice(1)) assert.deepEqual(Object.keys(row).sort(), ['disabled', 'id']);
  assert.equal(manifest.exports['./list-policy'], undefined);
  assert.equal(manifest.exports['./list-policy/locale/*.json'], undefined);
  assert.equal(manifest.exports['./tool'], undefined);
  for (const prefix of ['']) {
    const key = `./${prefix}locale/*.json`;
    const target = manifest.exports[key];
    assert.equal(target, key);
    assert.ok(manifest.files.includes(`${prefix}locale/*.json`));
    const directory = path.join(root, prefix, 'locale');
    const names = (await readdir(directory)).filter(name => name.endsWith('.json'));
    assert.ok(names.includes('en.json'));
    assert.ok(names.includes('zh.json'));
    for (const name of names) {
      assert.match(name.slice(0, -5), languageId, `${prefix}locale/${name}`);
      const dictionary = JSON.parse(await readFile(path.join(directory, name), 'utf8'));
      assert.equal(typeof dictionary.meta.title, 'string');
      assert.equal(typeof dictionary.meta.description, 'string');
    }
  }
});
