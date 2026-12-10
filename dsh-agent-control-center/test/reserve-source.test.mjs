// The normal output reservation is the cap the route declares: the model's own
// `maxTokens`, else the provider's `defaultMaxTokens`. A provider installer that
// writes only the route default (magpie does) must not make the settings page
// unreadable, and the page must name the field the number came from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyTargets, getSnapshot, TargetError } from '../compaction-patch.js';

const COMPACTION = `      - id: compaction
        name: cordis:group
        group: true
        config:
          - id: compaction-basic
            name: '@deepseek-ai/dsh-compaction-basic'
            config:
              thresholdRatio: 0.3
              headroomTokens: 8192
              maxTokens: 64000
              retainTokens: 10000
`;

function profileText(models) {
  return `- id: llm-pi-ai
  config:
    providers:
      magpie:
${models}
- id: preset-standard
  config:
    id: standard
    name: Standard
    order: 1
    plugins:
${COMPACTION}`;
}

// One model row that states only the route default, one that states its own cap.
const ROUTE_DEFAULT_ONLY = `        defaultMaxTokens: 32768
        models:
          - id: codemaker/deepseek-flash
            name: DeepSeek Flash
            contextWindow: 1000000
          - id: codemaker/gpt-6-luna-hc-yd
            name: GPT Luna
            contextWindow: 1000000
            maxTokens: 64000`;

const NEITHER_DECLARED = `        models:
          - id: codemaker/deepseek-flash
            name: DeepSeek Flash
            contextWindow: 1000000`;

async function setup(models) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agent-control-center-reserve-'));
  const profile = path.join(root, 'profiles', 'desktop');
  const home = path.join(root, 'home');
  await mkdir(profile, { recursive: true });
  await mkdir(home, { recursive: true });
  const patchPath = path.join(profile, 'cordis.patch.yml');
  await writeFile(patchPath, profileText(models), 'utf8');
  const homePatchPath = path.join(home, 'cordis.patch.yml');
  return {
    root,
    profile,
    home,
    patchPath,
    homePatchPath,
    options: { patchPath, homePatchPath },
  };
}

test('a model that declares no maxTokens reserves the provider defaultMaxTokens', async () => {
  const fixture = await setup(ROUTE_DEFAULT_ONLY);
  const snapshot = await getSnapshot(fixture.options);

  const [flash, luna] = snapshot.models;
  assert.equal(flash.model, 'codemaker/deepseek-flash');
  assert.equal(flash.actualReserve, 32768);
  assert.equal(flash.reserveSource, 'llm-pi-ai:providers.magpie.defaultMaxTokens');
  // The pressure budget is the window minus the declared reserve and headroom;
  // here the ratio (0.3 * 1000000) is the smaller cap, so the point is unchanged.
  assert.equal(flash.compactAtTokens, 300000);

  // A model-level cap still wins over the route default.
  assert.equal(luna.actualReserve, 64000);
  assert.equal(luna.reserveSource, 'llm-pi-ai:providers.magpie.models[codemaker/gpt-6-luna-hc-yd].maxTokens');
});

test('saving with no separate summarizer limit writes the route default as the model cap', async () => {
  const fixture = await setup(ROUTE_DEFAULT_ONLY);
  const snapshot = await getSnapshot(fixture.options);
  const body = {
    models: snapshot.models.map(model => ({
      provider: model.provider,
      model: model.model,
      enabled: true,
      compactAtTokens: model.compactAtTokens,
      reserveTokens: model.reserveTokens,
    })),
    retainTokens: snapshot.global.retainTokens,
    headroomTokens: snapshot.global.headroomTokens,
    summarizerMaxTokens: 'model',
  };
  const result = await applyTargets(body, fixture.options);
  assert.equal(result.changed, true);
  assert.equal(result.models.find(row => row.model === 'codemaker/deepseek-flash').actualReserve, 32768);

  const written = await readFile(fixture.homePatchPath, 'utf8');
  const flashPolicy = written.slice(written.indexOf('model: codemaker/deepseek-flash'));
  assert.equal(flashPolicy.includes('maxTokens: 32768'), true, 'the summarizer cap is the route default');
  assert.equal(written.includes('maxTokens: 64000'), true, 'the model-level cap keeps its own number');
  // The profile file keeps the model table; the reserve is never written back.
  assert.equal(await readFile(fixture.patchPath, 'utf8'), profileText(ROUTE_DEFAULT_ONLY));
  assert.deepEqual((await readdir(fixture.home)).filter(name => /\.tmp-/.test(name)), []);
});

test('a route that declares no cap at either level fails with both fields named', async () => {
  const fixture = await setup(NEITHER_DECLARED);
  await assert.rejects(
    getSnapshot(fixture.options),
    error => error instanceof TargetError
      && /maxTokens/.test(error.message)
      && /defaultMaxTokens/.test(error.message)
      && /codemaker\/deepseek-flash/.test(error.message),
  );
  assert.equal(await readFile(fixture.patchPath, 'utf8'), profileText(NEITHER_DECLARED));
  assert.deepEqual(await readdir(fixture.home), []);
});
