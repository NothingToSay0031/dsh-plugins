import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const languageId = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;

test('root and subpath locales use separate language-only directories and exported resources', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.name, '@local/dsh-agent-control-center');
  assert.equal(manifest.version, '0.6.0');
  const { default: yaml } = await import('../vendor/js-yaml.cjs');
  const patch = yaml.load(await readFile(path.join(root, 'cordis.patch.yml'), 'utf8'));
  assert.deepEqual(patch[0].insert.map(({ id, name }) => [id, name]), [
    ['agent-control-center', manifest.name],
    ['subagent-list-policy', `${manifest.name}/list-policy`],
  ]);
  for (const prefix of ['', 'list-policy/']) {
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
