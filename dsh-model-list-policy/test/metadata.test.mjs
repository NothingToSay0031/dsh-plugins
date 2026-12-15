import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Config, name } from '../index.js';

const root = new URL('../', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');

test('standalone bundle owns runtime, stable row identity and root display resources', async () => {
  const manifest = JSON.parse(await read('package.json'));
  assert.equal(manifest.name, '@local/dsh-model-list-policy');
  assert.deepEqual(Object.keys(manifest.dependencies), ['zod']);
  assert.equal(manifest.exports['.'], './index.js');
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json');
  assert.equal(manifest.exports['./icon'], './icon.svg');
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  for (const file of ['index.js', 'cordis.patch.yml', 'locale/*.json', 'icon.svg', 'README.md']) {
    assert.ok(manifest.files.includes(file), file);
  }
  assert.equal(name, 'subagent-list-policy');
  assert.deepEqual(Config.parse({}), { inactiveHours: 24, finishedJobHours: 6 });
  const patch = await read('cordis.patch.yml');
  assert.match(patch, /id: subagent-list-policy/);
  assert.match(patch, /name: '@local\/dsh-model-list-policy'/);
  assert.match(patch, /inactiveHours: 24/);
  assert.match(patch, /finishedJobHours: 6/);
  assert.doesNotMatch(await read('index.js'), /dsh-agent-control-center|\.\.\//);
  assert.doesNotMatch(patch, /dsh-agent-control-center/);
  const names = await readdir(new URL('locale/', root));
  assert.ok(names.includes('en.json'));
  assert.ok(names.includes('zh.json'));
  for (const filename of names) {
    assert.match(filename, /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*\.json$/);
    const dictionary = JSON.parse(await read(`locale/${filename}`));
    assert.equal(typeof dictionary.meta.title, 'string');
    assert.equal(typeof dictionary.meta.description, 'string');
  }
  const icon = await read('icon.svg');
  assert.match(icon, /width="36" height="36" viewBox="0 0 36 36"/);
  assert.doesNotMatch(icon, /<script|<style|<image|<text|foreignObject|\bon\w+=/i);
});
