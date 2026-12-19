import {test} from 'node:test';
import assert from 'node:assert/strict';
import { Collaboration } from '../core.js';
import { settingsSchema } from '../contracts.js';
const route=(model,provider='live')=>({provider,model});
function fixture(initial){
  let settings=initial;
  const providers=[{id:'live',name:'Live'}];
  let catalog=['a','b'];
  let efforts={a:['low','high'],b:[]};
  const domain={global:{get:()=>settings,set:async value=>{settings=settingsSchema.parse(value);}},table:()=>({entries:()=>[][Symbol.iterator]()})};
  const ctx={llm:{
    listProviders:()=>providers,
    listModels:async()=>catalog.map(id=>({id,name:id})),
    resolveModelInfo:async(_provider,model)=>{const ids=efforts[model];if(ids===undefined)throw new Error('unknown model');return{id:model,name:model.toUpperCase(),...(ids.length?{reasoning:{efforts:ids.map(id=>({id})),defaultEffort:ids.at(-1)}}:{})};},
  }};
  return{service:new Collaboration(ctx,domain),settings:()=>settings,setCatalog:v=>{catalog=v;},setEfforts:v=>{efforts=v;}};
}
test('V1 allow-list migrates into candidates with their supported efforts',async()=>{const f=fixture({version:1,modelsConfigured:true,createWorkspaceIds:[],allowedModels:[route('a'),route('ghost','gone')]});await f.service.initialize();const migrated=f.settings();assert.equal(migrated.version,3);assert.equal(migrated.revision,1);assert.deepEqual(migrated.candidates,[{provider:'live',model:'a',allowedEfforts:['low','high'],reasoningEffort:'high'},{provider:'gone',model:'ghost',allowedEfforts:[]}]);assert.deepEqual(migrated.default,{provider:'live',model:'a'});});
test('V1 unsaved settings migrate from the live catalog in listing order',async()=>{const f=fixture({version:1,modelsConfigured:false,createWorkspaceIds:[],allowedModels:[]});await f.service.initialize();assert.deepEqual(f.settings().candidates.map(candidate=>candidate.model),['a','b']);assert.deepEqual(f.settings().default,{provider:'live',model:'a'});});
test('V2 ladder becomes candidates in its old order and picks the first as default',async()=>{const f=fixture({version:2,active:[route('b'),route('a')],inactive:[route('c')],revision:4});await f.service.initialize();const migrated=f.settings();assert.equal(migrated.revision,5);assert.deepEqual(migrated.candidates.map(candidate=>candidate.model),['b','a']);assert.deepEqual(migrated.candidates[0],{provider:'live',model:'b',allowedEfforts:[]});assert.deepEqual(migrated.default,{provider:'live',model:'b'});});
test('an already migrated store needs no model enumeration on startup',async()=>{
  const initial={version:3,revision:7,default:{provider:'live',model:'a'},candidates:[{provider:'live',model:'a',allowedEfforts:['low','high'],reasoningEffort:'low'}]};
  const f=fixture(initial);
  f.service.catalog=()=>assert.fail('V3 startup must not enumerate providers');
  await f.service.initialize();
  assert.deepEqual(f.settings(),initial);
});
test('an empty V2 ladder migrates to no candidates and no default',async()=>{const f=fixture({version:2,active:[],inactive:[],revision:2});await f.service.initialize();assert.deepEqual(f.service.modelSettings(),{candidates:[],default:null,revision:3});});
test('the catalog lists each model with the efforts it really supports',async()=>{const f=fixture({version:3,revision:0,default:null,candidates:[]});const rows=await f.service.catalog(true);assert.deepEqual(rows.map(({model,efforts,available})=>({model,efforts,available})),[{model:'a',efforts:['low','high'],available:true},{model:'b',efforts:[],available:true}]);f.setEfforts({});const unknown=await f.service.catalog(true);assert.deepEqual(unknown.map(({model,available,efforts})=>({model,available,efforts})),[{model:'a',available:false,efforts:[]},{model:'b',available:false,efforts:[]}]);});
test('removed models stay configured instead of being silently dropped',async()=>{const f=fixture({version:3,revision:1,default:{provider:'live',model:'gone'},candidates:[{provider:'live',model:'gone',allowedEfforts:[]}]});f.setCatalog(['a']);await f.service.initialize();assert.deepEqual(f.service.modelSettings(),{candidates:[{provider:'live',model:'gone',allowedEfforts:[]}],default:{provider:'live',model:'gone'},revision:1});});

test('read-only Host roster and collab_models share exact rows without exposing the model catalog', async () => {
  const initial = { version: 3, revision: 1, default: route('a'), candidates: [
    { ...route('b'), allowedEfforts: [] },
    { ...route('a'), allowedEfforts: ['high'], reasoningEffort: 'high' },
    { ...route('gone'), allowedEfforts: [] },
  ] };
  const f = fixture(initial), agent = { id: 'owner', session: { header: {} } };
  f.service.ctx.agents = { get: id => id === agent.id ? agent : undefined };
  f.service.ctx.workspaceRegistry = { archivedSessionIds: [] };
  f.service.ctx.agentPresets = { list: async () => [{ id: 'standard', isDefault: true }] };
  const roster = await f.service.listCandidateModels();
  assert.deepEqual(roster, { models: [
    { model: 'live/b', name: 'B', capability: 1 },
    { model: 'live/a', name: 'A', capability: 2, default: true, efforts: ['high'], defaultEffort: 'high' },
  ] });
  assert.deepEqual(roster.models, (await f.service.models(agent)).models);
  assert.deepEqual(f.settings(), initial, 'reading never changes candidate settings');
  roster.models[1].efforts.push('low');
  assert.deepEqual((await f.service.listCandidateModels()).models[1].efforts, ['high']);
  await f.service.domain.global.set({ version: 3, revision: 2, default: null, candidates: [] });
  assert.deepEqual(await f.service.listCandidateModels(), { models: [] }, 'refresh reads the current saved list');
  const controller = new AbortController(); controller.abort();
  await assert.rejects(f.service.listCandidateModels(controller.signal), { name: 'AbortError' });
  f.service.stopping = true;
  await assert.rejects(f.service.listCandidateModels(), { code: 'STOPPED' });
});

test('plugin shutdown cancels an in-flight roster lookup and drains before domain close', async () => {
  const f = fixture({ version: 3, revision: 1, default: route('a'), candidates: [
    { ...route('a'), allowedEfforts: ['high'], reasoningEffort: 'high' },
  ] });
  const entered = Promise.withResolvers(); let lookupSignal, domainClosed = false;
  f.service.domain.close = async () => { domainClosed = true; };
  f.service.ctx.llm.resolveModelInfo = async (_provider, _model, signal) => {
    lookupSignal = signal; entered.resolve();
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  };
  const read = f.service.listCandidateModels(new AbortController().signal);
  const rejected = assert.rejects(read, /Session collaboration is stopping/);
  await entered.promise;
  await f.service.close(); await rejected;
  assert.equal(lookupSignal.aborted, true);
  assert.equal(domainClosed, true);
  assert.equal(f.service.inflight.size, 0);
});
