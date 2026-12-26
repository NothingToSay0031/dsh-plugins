import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, win32 } from 'node:path';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { PROJECTION, receiptFold, routeKey, saveModelsSchema, validateCapability, allowedEffortsFor, highestReasoningEffort } from './contracts.js';

export class CollabError extends Error {
  constructor(code, message) { super(message); this.name = 'CollabError'; this.code = code; }
}
const fail = (code, message) => { throw new CollabError(code, message); };
const clone = value => structuredClone(value);
const canonical = value => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]))
  : Array.isArray(value) ? value.map(canonical) : value;
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const text = (value, field, max = 16000) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail('INVALID_INPUT', `${field} must contain 1–${max} characters`);
  return value;
};
const keyOf = (from, kind, key) => `collab-${kind}-${hash([from, text(key, 'request_id', 160)]).slice(0, 40)}`;
const nameKey = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
/** Newest delivery records kept for idempotency, reply routing and rate limits. */
const MAX_REQUESTS = 2000;
/** Records younger than this are never pruned, so rate limiting and idempotency stay exact. */
const REQUEST_RETENTION_MS = 60000;
/** Cold Session logs read at the same time. One workspace log reaches tens of MB. */
const MAX_LOG_READS = 2;
/** Cold Session logs read per page, so one inbox page cannot turn into a hundred reads. */
const MAX_LOG_READS_PER_CALL = 4;
/** History previews stay small; full bodies require an explicit message_id lookup. */
const HISTORY_PREVIEW_CHARS = 240;
const HISTORY_MAX_LIMIT = 50;
/** How long a negative acceptance result is trusted before the log is read again. */
const EVIDENCE_TTL_MS = 60000;

// Preserve the live projection's exact order and eviction semantics. Bound
// time as well as event count because some payloads are lazy disk reads.
async function foldEvidence(events, signal, shutdown) {
  let state = { receipts: {} };
  const end = events.length;
  let since = performance.now(), count = 0;
  for (let i = 0; i < end; i++) {
    if (i in events) state = receiptFold(state, events[i]);
    if (++count === 2048 || ((count & 15) === 0 && performance.now() - since >= 4)) {
      if (i + 1 === end) break;
      await yieldTurn();
      signal?.throwIfAborted(); shutdown.throwIfAborted();
      since = performance.now(); count = 0;
    }
  }
  return state;
}

/** Counting semaphore that hands its slot straight to the next waiter. */
class Semaphore {
  constructor(limit) { this.limit = limit; this.active = 0; this.waiters = []; }
  async acquire() {
    if (this.active >= this.limit) await new Promise(resolve => this.waiters.push(resolve));
    else this.active += 1;
  }
  release() {
    const next = this.waiters.shift();
    if (next) next(); else this.active -= 1;
  }
}
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(freeze); }
  return value;
};

/** Autonomous peer coordination. The UI owns only model ordering; Agent tools own all messaging. */
export class Collaboration {
  constructor(ctx, domain, options = {}) {
    this.ctx = ctx; this.domain = domain; this.requests = domain.table('requests');
    this.lastSendAt = [...this.requests.entries()].reduce((latest, [, record]) => record.kind === 'send' ? Math.max(latest, record.createdAt) : latest, 0);
    this.locks = new Map(); this.inflight = new Set(); this.handles = new Map(); this.stopping = false;
    // createdLimit is a soft threshold, not a cap: creation is never refused for count.
    // Above it, create results carry a reminder to archive or reuse; archived targets do not count.
    this.createdLimit = options.createdLimit ?? 64; this.perMinute = options.perMinute ?? 40;
    this.catalogCache = null;
    this.shutdown = new AbortController();
    // Acceptance evidence for a closed target lives in that Session's log, and
    // one workspace log reaches tens of MB, so the reads are bounded, grouped
    // by target, and remembered instead of repeated for every call.
    this.evidence = new Map(); this.evidenceCursor = 0; this.logReads = new Semaphore(MAX_LOG_READS);
  }
  async run(fn) {
    if (this.stopping) fail('STOPPED', 'Session collaboration is stopping');
    const work = Promise.resolve().then(() => {
      if (this.stopping) fail('STOPPED', 'Session collaboration is stopping');
      return fn();
    });
    this.inflight.add(work);
    try { return await work; } finally { this.inflight.delete(work); }
  }
  async serial(key, fn) {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(fn); this.locks.set(key, task);
    try { return await task; } finally { if (this.locks.get(key) === task) this.locks.delete(key); }
  }
  archived(id) { return (this.ctx.workspaceRegistry.archivedSessionIds ?? []).includes(id); }
  ordinary(agent) { return !!agent && agent.session.header.origin !== 'subagent'; }
  assertLive(agent) {
    if (!agent || this.ctx.agents.get(agent.id) !== agent) fail('STALE_SESSION', 'The Session is no longer live; discover running or idle peers again');
    if (!this.ordinary(agent)) fail('NOT_INDEPENDENT', 'Use the existing Subagent tools for parent/child Agents');
    if (this.archived(agent.id)) fail('ARCHIVED', 'Archived Sessions do not participate in autonomous collaboration');
    return agent;
  }
  // A persisted subagent has the same Session surface as an independent peer.
  // Check its header before resolveAgent() so a closed-target resume cannot wake
  // a child that still belongs to the native parent/child router.
  async assertIndependentTarget(sessionId) {
    const live = this.ctx.agents.get(sessionId);
    if (live) return this.assertLive(live);
    if (!this.ctx.sessionQuery || typeof this.ctx.sessionQuery.listSessions !== 'function') return undefined;
    let records;
    try { records = await this.ctx.sessionQuery.listSessions(); } catch { return undefined; }
    const record = records.find(item => item?.header?.id === sessionId);
    if (record?.header?.origin === 'subagent') fail('NOT_INDEPENDENT', 'Use the existing Subagent tools for parent/child Agents');
    return undefined;
  }
  livePeers() { return this.ctx.agents.list().filter(a => this.ordinary(a) && !this.archived(a.id)); }
  settings() { return clone(this.domain.global.get()); }
  /**
   * The user's candidate model settings: ordered candidates, allowed efforts and one default.
   * @returns the stored settings once migration has run.
   */
  modelSettings() {
    const stored = this.settings();
    if (stored.version !== 3) fail('NOT_READY', 'The candidate models are still initializing');
    return { candidates: stored.candidates, default: stored.default, revision: stored.revision };
  }
  /**
   * Every model the Host currently advertises, with the efforts it accepts.
   *
   * The user's page adds candidates from this list, so each model's capabilities resolve once
   * per cache window instead of on every keystroke.
   */
  async catalog(force = false) {
    const providers = this.ctx.llm.listProviders();
    const providerSignature = providers.map(provider => provider.id).sort().join('\n');
    if (!force && this.catalogCache && this.catalogCache.providerSignature === providerSignature && this.catalogCache.expires > Date.now()) return clone(this.catalogCache.rows);
    const rows = [];
    for (const provider of providers) {
      let models;
      try { models = await this.ctx.llm.listModels(provider.id); } catch { continue; }
      for (const model of models) {
        let info, efforts = [];
        try {
          info = await this.ctx.llm.resolveModelInfo(provider.id, model.id);
          efforts = (info?.reasoning?.efforts ?? []).map(level => level.id);
        } catch { /* Listed but unresolvable: the page keeps it addable and reports no efforts. */ }
        rows.push({ provider: provider.id, model: model.id, name: info?.name || model.name || model.id, providerName: provider.name || provider.id, available: info !== undefined, efforts });
      }
    }
    const unique = [...new Map(rows.map(row => [routeKey(row), row])).values()];
    this.catalogCache = { rows: unique, providerSignature, expires: Date.now() + 30000 };
    return clone(unique);
  }
  async supportedEfforts(provider, model, signal) {
    try { const info = await this.ctx.llm.resolveModelInfo(provider, model, signal); return (info?.reasoning?.efforts ?? []).map(level => level.id); } catch { return []; }
  }
  /** Resolve one route to its exact call config, reporting failure as a selectable-model error. */
  async resolvedCallConfig(route, signal) {
    try { return await this.ctx.llm.resolveCallConfig(route, signal); }
    catch (error) { fail('MODEL_UNAVAILABLE', `${route.provider}/${route.model} could not be resolved: ${error instanceof Error ? error.message : String(error)}`); }
  }
  highestEffort(efforts) {
    if (!efforts.length) return undefined;
    try { return highestReasoningEffort({ reasoning: { efforts: efforts.map(id => ({ id })) } }); } catch { return efforts.at(-1); }
  }
  /**
   * One-time migration into candidate settings.
   *
   * A V2 ladder becomes its active models in the same order, and each candidate gets its
   * concrete allowed efforts plus default effort, so the page shows real choices instead of the
   * old implicit "highest supported level" rule. A V1 allow-list migrates the same way.
   */
  async initialize() {
    await this.serial('settings', async () => {
      const stored = this.settings();
      if (stored.version === 3) return;
      const routes = stored.version === 1 ? (stored.modelsConfigured ? stored.allowedModels : await this.catalog(true)) : stored.active;
      const unique = [...new Map(routes.map(route => [routeKey(route), { provider: route.provider, model: route.model }])).values()];
      const candidates = [];
      for (const route of unique) {
        const efforts = await this.supportedEfforts(route.provider, route.model);
        const defaultEffort = this.highestEffort(efforts);
        candidates.push({ ...route, allowedEfforts: efforts, ...(defaultEffort === undefined ? {} : { reasoningEffort: defaultEffort }) });
      }
      await this.domain.global.set({ version: 3, revision: (stored.revision ?? 0) + 1, default: candidates.length ? { provider: candidates[0].provider, model: candidates[0].model } : null, candidates });
    });
    return this.modelSettings();
  }
  /**
   * Save the user's candidate list.
   *
   * Validation follows the dispatch console: every candidate must resolve to exactly its own
   * provider/model/effort, the default must be one of the candidates, and a stale revision is
   * refused instead of overwriting another page's save.
   */
  async saveModels(input) {
    const parsed = saveModelsSchema.parse(input);
    return this.serial('settings', async () => {
      const current = this.modelSettings();
      if (current.revision !== parsed.revision) fail('REVISION_CONFLICT', 'The candidate models were changed elsewhere. Reload before saving; your draft has not been saved.');
      if (parsed.revision === Number.MAX_SAFE_INTEGER) fail('REVISION_EXHAUSTED', 'The settings revision cannot be incremented safely.');
      const keys = parsed.candidates.map(routeKey);
      if (new Set(keys).size !== keys.length) fail('DUPLICATE_MODEL', 'Each candidate provider/model must appear only once');
      if (!keys.includes(routeKey(parsed.default))) fail('DEFAULT_NOT_CANDIDATE', 'Choose the default model from the candidate models');
      for (const candidate of parsed.candidates) {
        if (!this.ctx.llm.listProviders().some(provider => provider.id === candidate.provider)) fail('MODEL_UNAVAILABLE', `Provider "${candidate.provider}" is unavailable.`);
        const supported = await this.supportedEfforts(candidate.provider, candidate.model);
        if (supported.length && !candidate.allowedEfforts.length) fail('EFFORT_REQUIRED', `Choose the allowed efforts and a default effort for ${candidate.provider}/${candidate.model}.`);
        for (const effort of candidate.allowedEfforts) {
          if (!supported.includes(effort)) fail('EFFORT_UNAVAILABLE', `"${effort}" is not supported by ${candidate.provider}/${candidate.model}.`);
        }
        const resolved = await this.resolvedCallConfig({ provider: candidate.provider, model: candidate.model, ...(candidate.reasoningEffort === undefined ? {} : { reasoningEffort: candidate.reasoningEffort }) });
        if (resolved.provider !== candidate.provider || resolved.model !== candidate.model) fail('MODEL_CHANGED', `The provider resolved a different model for ${candidate.provider}/${candidate.model}.`);
        if (resolved.reasoningEffort !== candidate.reasoningEffort) fail('EFFORT_CHANGED', `The provider resolved a different effort for ${candidate.provider}/${candidate.model}.`);
      }
      const next = { version: 3, revision: parsed.revision + 1, default: parsed.default, candidates: parsed.candidates };
      await this.domain.global.set(next);
      return clone(next);
    });
  }
  async namesFor(ids) {
    const unique = [...new Set(ids.filter(Boolean))], names = new Map();
    const titleService = this.ctx.get('sessionTitle');
    const cold = [];
    for (const id of unique) {
      const session = this.ctx.sessions.get(id);
      const title = session ? titleService?.get(session)?.title : undefined;
      if (title) names.set(id, title); else cold.push(id);
    }
    if (cold.length) {
      try {
        for (const result of await this.ctx.sessionQuery.readTitleSnapshots(cold)) {
          if (result.status === 'fulfilled' && result.value.title?.title) names.set(result.sessionId, result.value.title.title);
        }
      } catch { /* Stored send-time names remain available if a Session cannot be read. */ }
    }
    return names;
  }
  async sessionName(id, fallback = '未命名会话') { return (await this.namesFor([id])).get(id) || fallback; }
  /**
   * Session ids the Host lists as blank: created for a conversation that never
   * received a turn. They carry no title and no content, so discovery hides them
   * by default rather than listing one ambiguous "未命名会话" per abandoned open.
   * @returns the blank identities, or none when this Host cannot report them.
   */
  async blankIds() {
    const controller = this.ctx.sessionController;
    if (!controller || typeof controller.list !== 'function') return new Set();
    try {
      const value = await controller.list({}, this.shutdown.signal);
      return new Set((value?.items ?? []).filter(item => item?.blank === true).map(item => item.sessionId));
    } catch {
      // An unreadable projection cache must not fail discovery; unknown rows stay visible.
      return new Set();
    }
  }
  /**
   * Archive the Sessions that never received a turn.
   *
   * The official sidebar hides blank Sessions, so the user has no other way to remove those
   * empty rows. This owner-only action is exposed on the settings page; a live Session is
   * skipped because an open empty tab is still one the user may start using.
   */
  async archiveBlank() {
    const controller = this.ctx.sessionController;
    if (!controller || typeof controller.list !== 'function') fail('UNSUPPORTED', 'This Host cannot list Sessions');
    const value = await controller.list({}, this.shutdown.signal);
    const archived = [], failed = [];
    for (const item of value?.items ?? []) {
      const id = item?.sessionId;
      if (!id || item.blank !== true || this.archived(id) || this.ctx.agents.get(id) !== undefined) continue;
      try { await this.ctx.workspaceRegistry.archiveSession(id); archived.push(id); }
      catch (error) { failed.push({ sessionId: id, error: error instanceof Error ? error.message : String(error) }); }
    }
    return { archived: archived.length, failed };
  }
  /**
   * Archive one collaborator the calling Session created.
   *
   * Ownership is the durable create record, which pruning never removes. The
   * target is addressed without waking it: a closed collaborator archives from
   * persistence alone. The Host's activity gate refuses a running collaborator
   * (a turn waiting for an approval or an answer included); this tool reports
   * that refusal instead of forcing a stop. Retrying an already archived
   * collaborator resolves idempotently, even though discovery hides it.
   */
  async archive(agent, input) {
    this.assertLive(agent);
    const owned = [...this.requests.entries()].map(([, record]) => record)
      .filter(record => record.kind === 'create' && record.from === agent.id && record.state === 'created');
    const notCreator = () => fail('NOT_CREATOR', 'Only the Session that created a collaborator can archive it');
    let sessionId, name;
    if (input.session_id !== undefined) {
      sessionId = text(input.session_id, 'session_id', 200);
      const row = this.routingRows().find(item => item.sessionId === sessionId) ?? await this.closedCandidateById(sessionId);
      if (row) name = row.name;
      else if (this.archived(sessionId)) {
        if (!owned.some(record => record.to === sessionId)) notCreator();
        return { sessionId, name: await this.sessionName(sessionId), status: 'already-archived' };
      } else fail('TARGET_NOT_FOUND', 'No Session matches that Session id');
    } else {
      const expected = text(input.name, 'name', 100);
      const candidates = [
        ...this.routingRows().filter(row => nameKey(row.name) === nameKey(expected)),
        ...(await this.closedCandidates(expected)),
      ];
      if (candidates.length > 1) {
        const labels = candidates.map(row => `${row.name} · ${row.workspaceTitle || '未归属工作区'} · ${row.status} · ${row.sessionId.slice(-8)}`);
        fail('AMBIGUOUS_TARGET', `Several Sessions share this name; archive by session_id. Candidates: ${labels.join('; ')}`);
      }
      if (candidates.length === 1) { sessionId = candidates[0].sessionId; name = candidates[0].name; }
      else {
        // A retry after a successful archive stays idempotent: the archived row is hidden from discovery.
        const archivedOwned = owned.filter(record => this.archived(record.to));
        const names = await this.namesFor(archivedOwned.map(record => record.to));
        const match = archivedOwned.find(record => nameKey(names.get(record.to)) === nameKey(expected));
        if (!match) fail('TARGET_NOT_FOUND', 'No Session matches that exact name');
        return { sessionId: match.to, name: names.get(match.to), status: 'already-archived' };
      }
    }
    const live = this.ctx.agents.get(sessionId);
    if (live) { if (!this.ordinary(live)) fail('NOT_INDEPENDENT', 'Use the existing Subagent tools for parent/child Agents'); }
    else await this.assertIndependentTarget(sessionId);
    if (!owned.some(record => record.to === sessionId)) notCreator();
    if (this.archived(sessionId)) return { sessionId, name: name ?? await this.sessionName(sessionId), status: 'already-archived' };
    try { await this.ctx.workspaceRegistry.archiveSession(sessionId); }
    catch (error) {
      if (error?.name === 'WorkspaceActiveSessionError') fail('PEER_ACTIVE', `The collaborator is still active (${(error.activity ?? []).map(item => item.kind).join(', ') || 'running'}); let it finish or ask the user to stop it, then archive again`);
      if (error?.name === 'WorkspaceUnknownSessionError') fail('TARGET_NOT_FOUND', 'The collaborator no longer exists');
      fail('ARCHIVE_FAILED', `The collaborator could not be archived: ${error?.message ?? error}`);
    }
    return { sessionId, name: name ?? await this.sessionName(sessionId), status: 'archived' };
  }
  /** Wake a persisted but closed Session through the public Session Controller, then re-read the live Agent. */
  async resume(sessionId) {
    if (this.archived(sessionId)) fail('ARCHIVED', 'Archived Sessions do not participate in autonomous collaboration');
    const live = await this.assertIndependentTarget(sessionId);
    if (live) return live;
    const controller = this.ctx.sessionController ?? this.ctx.get?.('sessionController');
    if (!controller || typeof controller.resolveAgent !== 'function') fail('RESUME_UNAVAILABLE', 'This deployment cannot open a closed Session; ask the user to open it first');
    let resolved;
    try { resolved = await controller.resolveAgent(sessionId); }
    catch (error) { fail('RESUME_FAILED', `The closed Session could not be opened: ${error?.message ?? error}`); }
    // The public resolver reports a stable failure object instead of throwing.
    const failure = resolved?.error;
    if (failure) fail('RESUME_FAILED', `The closed Session could not be opened: ${failure.code ?? 'error'}: ${failure.message ?? JSON.stringify(failure)}`);
    const target = this.ctx.agents.get(sessionId);
    if (!target) fail('RESUME_FAILED', 'The closed Session did not become live; it may be open in another DSH instance');
    return target;
  }
  /** All persisted independent Sessions that are not loaded; never wake them for discovery. */
  async closedRows(sessionId) {
    if (!this.ctx.sessionQuery || typeof this.ctx.sessionQuery.listSessions !== 'function') return [];
    const records = await this.ctx.sessionQuery.listSessions();
    const closed = records.filter(record => (sessionId === undefined || record.header.id === sessionId)
      && record.header.origin !== 'subagent' && !this.ctx.agents.get(record.header.id) && !this.archived(record.header.id))
      .sort((left, right) => right.header.createdAt - left.header.createdAt || left.header.id.localeCompare(right.header.id));
    if (!closed.length) return [];
    // Keep title observations bounded even when the history contains thousands of Sessions.
    const names = new Map();
    for (let offset = 0; offset < closed.length; offset += MAX_LOG_READS) {
      for (const [id, title] of await this.namesFor(closed.slice(offset, offset + MAX_LOG_READS).map(record => record.header.id))) names.set(id, title);
    }
    const membership = new Map();
    for (const workspace of this.ctx.workspaceRegistry.list()) {
      for (const id of workspace.sessionIds) if (!membership.has(id)) membership.set(id, workspace);
    }
    return closed.map(record => {
      const cwd = record.header.cwd ?? '';
      const match = membership.get(record.header.id);
      return { sessionId: record.header.id, name: names.get(record.header.id) || '未命名会话', workspaceId: match?.id ?? null, workspaceTitle: match?.title ?? '', workspacePath: match?.path ?? '', cwd, status: 'closed' };
    });
  }
  /** Closed Sessions matched by exact title and optional workspace. */
  async closedCandidates(name, workspace) {
    return (await this.closedRows()).filter(row => nameKey(row.name) === nameKey(name) && this.matchesWorkspace(row, workspace));
  }
  /** Closed Sessions matched by exact id, without depending on a readable title. */
  async closedCandidateById(sessionId) {
    return (await this.closedRows(sessionId))[0];
  }
  workspaceRows() { return this.ctx.workspaceRegistry.list().map(w => ({ id: w.id, title: w.title, path: w.path })); }
  routingRows() {
    const titles = this.ctx.get('sessionTitle');
    if (!titles) fail('TITLE_SERVICE_UNAVAILABLE', 'Live Session titles cannot be validated; refuse to guess a recipient');
    const workspaces = this.ctx.workspaceRegistry.list();
    return this.livePeers().map(a => {
      const workspace = workspaces.find(w => w.sessionIds.includes(a.id));
      return { sessionId: a.id, name: titles.get(a.session)?.title || '未命名会话', workspaceId: workspace?.id ?? null, workspaceTitle: workspace?.title ?? '', workspacePath: workspace?.path ?? '', cwd: a.session.header.cwd ?? '', status: a.status === 'running' ? 'running' : 'idle' };
    });
  }
  async sessionRows() { return this.routingRows(); }
  async workspaceSelector(workspace) {
    if (workspace === undefined) return undefined;
    const value = text(workspace, 'workspace', 1000).trim();
    const exact = this.ctx.workspaceRegistry.get(value);
    if (exact) return { id: exact.id };
    if (isAbsolute(value) || win32.isAbsolute(value)) {
      try {
        const resolved = await this.ctx.workspaceRegistry.resolveByPath(value);
        if (!resolved) fail('WORKSPACE_NOT_FOUND', 'The directory is not a registered workspace');
        return { id: resolved.id };
      } catch (error) {
        if (error instanceof CollabError) throw error;
        fail('WORKSPACE_NOT_FOUND', 'The workspace directory cannot be resolved; do not guess from similar names');
      }
    }
    return { title: nameKey(value) };
  }
  matchesWorkspace(row, selector) {
    return !selector || (selector.id !== undefined ? row.workspaceId === selector.id : nameKey(row.workspaceTitle) === selector.title);
  }
  async targetRows(agent) {
    return (await this.sessionRows()).filter(row => row.sessionId !== agent.id);
  }
  annotateNames(rows) {
    const count = new Map();
    for (const row of rows) count.set(nameKey(row.name), (count.get(nameKey(row.name)) ?? 0) + 1);
    return rows.map(row => ({ ...row, sameNameCount: count.get(nameKey(row.name)), needsDisambiguation: count.get(nameKey(row.name)) > 1 }));
  }
  async discover(agent, input = {}) {
    this.assertLive(agent);
    const offset = input.offset ?? 0, limit = input.limit ?? 20;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) fail('INVALID_INPUT', 'offset must be a non-negative safe integer and limit must be between 1 and 100');
    const query = nameKey(input.query), workspace = input.session_id ? undefined : await this.workspaceSelector(input.workspace);
    const byId = new Map((await this.closedRows()).map(row => [row.sessionId, row]));
    // Re-read live rows after the cold observations so a newly opened Session wins.
    for (const row of await this.targetRows(agent)) byId.set(row.sessionId, row);
    // Blank rows are tagged before naming so they stay identifiable, but names are counted
    // only among rows a caller can see: an abandoned open cannot make a visible Session's
    // name look duplicated.
    const blanks = await this.blankIds();
    const rows = [...byId.values()]
      .filter(row => row.sessionId !== agent.id && !this.archived(row.sessionId))
      .map(row => blanks.has(row.sessionId) ? { ...row, status: 'blank' } : row)
      .sort((left, right) => left.sessionId.localeCompare(right.sessionId));
    let sessions;
    // Names are counted inside what a caller can see; a hidden blank row is not a peer.
    const visible = rows.filter(row => row.status !== 'blank');
    const named = this.annotateNames(visible);
    if (input.session_id) {
      // An explicit id is exact — including a blank Session — and ignores the other selectors.
      const id = text(input.session_id, 'session_id', 200);
      const annotated = new Map(named.map(row => [row.sessionId, row]));
      sessions = rows.filter(row => row.sessionId === id).map(row => annotated.get(row.sessionId) ?? row);
    } else {
      sessions = named.filter(row => (!input.name || nameKey(row.name) === nameKey(input.name))
        && this.matchesWorkspace(row, workspace) && (!query || nameKey(JSON.stringify(row)).includes(query)));
    }
    this.assertLive(agent);
    const result = {
      sessions: sessions.slice(offset, offset + limit).map(row => ({ sessionId: row.sessionId, name: row.name, status: row.status, ...(row.workspaceTitle ? { workspace: row.workspaceTitle } : {}), ...(row.needsDisambiguation ? { ambiguous: true } : {}) })),
      total: sessions.length, offset, limit,
      nextOffset: offset + limit < sessions.length ? offset + limit : null,
    };
    if (input.include_workspaces) {
      const workspaces = this.workspaceRows(), counts = new Map();
      for (const workspace of workspaces) counts.set(nameKey(workspace.title), (counts.get(nameKey(workspace.title)) ?? 0) + 1);
      result.workspaces = workspaces.map(row => ({ id: row.id, title: row.title, ...(counts.get(nameKey(row.title)) > 1 ? { path: row.path } : {}) }));
    }
    return result;
  }
  async resolveTarget(agent, input, signal) {
    this.assertLive(agent);
    if ((input.target_name === undefined) === (input.target_session_id === undefined)) fail('INVALID_TARGET', 'Supply exactly one of target_name or target_session_id');
    if (input.target_name !== undefined) text(input.target_name, 'target_name', 100);
    const rows = await this.targetRows(agent);
    let selected, basis, workspace = null;
    if (input.target_session_id) {
      // An explicit Session id is an exact address: no name matching, no ambiguity prompt.
      const id = text(input.target_session_id, 'target_session_id', 200);
      if (id === agent.id) fail('SELF_SEND', 'Use your own context instead of messaging yourself');
      selected = rows.find(row => row.sessionId === id) ?? await this.closedCandidateById(id);
      if (!selected) fail('TARGET_NOT_FOUND', 'No Session matches that Session id');
      basis = 'session-id';
    } else {
      if (!input.target_name) fail('INVALID_TARGET', 'Supply a target name or session id');
      const expectedName = input.target_name;
      workspace = await this.workspaceSelector(input.target_workspace);
      let candidates = rows.filter(row => nameKey(row.name) === nameKey(expectedName) && this.matchesWorkspace(row, workspace));
      if (!candidates.length) candidates = await this.closedCandidates(expectedName, workspace ?? undefined);
      if (!candidates.length) fail('TARGET_NOT_FOUND', 'No Session matches that exact name and workspace');
      if (candidates.length === 1) { selected = candidates[0]; basis = input.target_workspace ? 'workspace' : 'unique-name'; }
      else {
        const questions = this.ctx.get('userQuestions');
        const labels = candidates.map((row, index) => `${index + 1}. ${row.name} · ${row.workspaceTitle || '未归属工作区'} · ${row.cwd || '无目录'} · ${row.sessionId.slice(-8)}`);
        if (!questions) fail('AMBIGUOUS_TARGET', `Several Sessions share this name. Ask the user which one; do not pick the first or broadcast. Candidates: ${labels.join('; ')}`);
        // This is a recipient clarification, not a new authority grant. The human answer is not model-supplied.
        const answer = await questions.ask({
          agent, signal: AbortSignal.any([this.shutdown.signal, ...(signal ? [signal] : [])]),
          questions: [{ id: 'collab-target', header: '确认接收会话', question: `找到 ${candidates.length} 个名为“${expectedName}”的会话，你指的是哪一个？`,
            detail: '名称不唯一，尚未发送任何消息。请选择工作区；同工作区重名时，用会话标识尾号区分。',
            options: labels.map((label, index) => ({ label, description: `${candidates[index].status} · ${candidates[index].cwd || '无目录'}` })), multiSelect: false }],
        });
        const item = answer.answers.find(value => value.id === 'collab-target');
        const index = item?.selected.length === 1 ? labels.indexOf(item.selected[0]) : -1;
        if (index < 0) fail('TARGET_NOT_SELECTED', 'No single offered Session was chosen. Do not infer a recipient from free text; clarify again.');
        selected = candidates[index]; basis = 'human-confirmed';
      }
    }
    signal?.throwIfAborted(); this.assertLive(agent);
    let target = this.ctx.agents.get(selected.sessionId);
    if (!target) {
      target = await this.resume(selected.sessionId);
      const live = this.routingRows().find(row => row.sessionId === target.id);
      if (live) selected = live;
      basis = 'resumed-session';
    }
    this.assertLive(target);
    return { target, row: selected, basis, requestedWorkspace: workspace ?? null };
  }
  validateTarget(agent, resolution) {
    this.assertLive(agent); this.assertLive(resolution.target);
    if (['thread', 'created-session'].includes(resolution.basis)) return;
    if (resolution.basis === 'session-id') {
      // The id already pins the recipient; a later rename must not redirect this delivery.
      if (resolution.target.id !== resolution.row.sessionId) fail('TARGET_CHANGED', 'The addressed Session changed before delivery. Nothing has been sent.');
      this.assertLive(agent); this.assertLive(resolution.target);
      return;
    }
    if (resolution.basis === 'resumed-session') {
      // A just-resumed Session may not be registered under a workspace yet, so compare durable identity instead.
      if ((resolution.target.session.header.cwd ?? '') !== (resolution.row.cwd ?? '')) fail('TARGET_CHANGED', 'The reopened Session moved before delivery. Nothing has been sent.');
      this.assertLive(agent); this.assertLive(resolution.target);
      return;
    }
    // No await between this live registry/title snapshot and steer: asynchronous history reads cannot validate routing.
    const rows = this.routingRows().filter(row => row.sessionId !== agent.id), current = rows.find(row => row.sessionId === resolution.target.id);
    if (!current || nameKey(current.name) !== nameKey(resolution.row.name) || current.workspaceId !== resolution.row.workspaceId || current.workspacePath !== resolution.row.workspacePath || current.cwd !== resolution.row.cwd) {
      fail('TARGET_CHANGED', 'The chosen Session was renamed, moved, or closed before delivery. Rediscover; nothing has been sent.');
    }
    if (!this.matchesWorkspace(current, resolution.requestedWorkspace ?? undefined)) fail('TARGET_CHANGED', 'The selected Session no longer belongs to the requested workspace');
    if (['unique-name', 'workspace'].includes(resolution.basis)) {
      const candidates = rows.filter(row => nameKey(row.name) === nameKey(current.name) && this.matchesWorkspace(row, resolution.requestedWorkspace ?? undefined));
      if (candidates.length !== 1 || candidates[0].sessionId !== resolution.target.id) fail('AMBIGUOUS_TARGET', 'Another same-named Session appeared before delivery. Clarify the recipient before retrying.');
    }
    this.assertLive(agent); this.assertLive(resolution.target);
  }
  /**
   * Read-only Host API: ctx.get('sessionCollaboration')?.listCandidateModels(signal).
   * Returns the exact collab_models rows, in user order, without requiring a live Agent.
   * Each call reads current candidate settings; it never returns the broader model catalog.
   */
  async listCandidateModels(signal) {
    signal = signal ? AbortSignal.any([signal, this.shutdown.signal]) : this.shutdown.signal;
    return this.run(async () => {
      signal?.throwIfAborted();
      const settings = this.modelSettings(), rows = [];
      for (let index = 0; index < settings.candidates.length; index++) {
        signal?.throwIfAborted();
        const candidate = settings.candidates[index];
        const isDefault = settings.default !== null && routeKey(settings.default) === routeKey(candidate);
        const label = `${candidate.provider}/${candidate.model}`, capability = index + 1;
        let info;
        try { info = await this.ctx.llm.resolveModelInfo(candidate.provider, candidate.model, signal); }
        catch {
          signal?.throwIfAborted();
          continue;
        }
        signal?.throwIfAborted();
        const supported = (info?.reasoning?.efforts ?? []).map(level => level.id);
        const efforts = allowedEffortsFor(candidate, supported);
        const defaultEffort = efforts.length ? (candidate.reasoningEffort ?? this.highestEffort(efforts)) : undefined;
        rows.push({ model: label, name: info?.name || candidate.model, capability, ...(isDefault ? { default: true } : {}), ...(efforts.length ? { efforts, defaultEffort } : {}) });
      }
      return { models: rows };
    });
  }
  async models(agent, input = {}) {
    this.assertLive(agent);
    const result = await this.listCandidateModels();
    const rows = result.models;
    if (input.include_presets) {
      const presets = await this.ctx.agentPresets.list();
      result.presets = presets.filter(preset => !preset.broken).map(preset => ({ id: preset.id, ...(preset.name ? { name: preset.name } : {}) }));
    } else {
      result.defaultPreset = (await this.ctx.agentPresets.list()).find(preset => preset.isDefault && !preset.broken)?.id;
    }
    if (!rows.length) {
      result.setupRequired = true;
      result.hint = 'Ask the user to add candidate models.';
    }
    return result;
  }
  /** Resolve one Agent selection against the user's candidate models. */
  async chooseSelection(input, signal) {
    const settings = this.modelSettings();
    if (!settings.candidates.length) fail('SETUP_REQUIRED', 'No candidate models are configured. Ask the user to add candidates and a default in the collaboration sidebar page.');
    let candidate;
    if (input.capability !== undefined) {
      if (!Number.isInteger(input.capability) || input.capability < 1) fail('INVALID_INPUT', 'capability must be a positive integer starting at 1');
      candidate = settings.candidates[input.capability - 1];
      if (!candidate) fail('CAPABILITY_UNAVAILABLE', `capability must be between 1 and ${settings.candidates.length}; omit it to use the default candidate.`);
    }
    if (input.model !== undefined) {
      const wanted = text(input.model, 'model', 300).trim();
      const named = await this.namedCandidate(settings.candidates, wanted, signal);
      // Both fields are optional aliases for the same user-ordered candidate. Accept the
      // redundancy only when they agree, so a stale rank can never silently choose another model.
      if (candidate !== undefined && routeKey(candidate) !== routeKey(named)) {
        fail('INVALID_INPUT', `capability ${input.capability} selects ${candidate.provider}/${candidate.model}, but model "${wanted}" selects ${named.provider}/${named.model}. Pass a matching capability and model, or omit one of them.`);
      }
      candidate ??= named;
    }
    if (candidate === undefined) {
      if (settings.default === null) fail('SETUP_REQUIRED', 'Choose a default candidate model in the collaboration sidebar page first.');
      candidate = settings.candidates.find(route => routeKey(route) === routeKey(settings.default));
      if (!candidate) fail('SETUP_REQUIRED', 'The configured default model is not a candidate. Reload the collaboration sidebar page.');
    }
    return this.selectionFor(candidate, signal, input.reasoning_effort);
  }
  /** Select one explicitly named model, but only from the user's candidate models. */
  async namedCandidate(candidates, model, signal) {
    const wanted = text(model, 'model', 300).trim();
    const metadata = new Map((await this.catalog()).map(row => [routeKey(row), row])), labels = new Map();
    for (const candidate of candidates) {
      let name;
      try { name = (await this.ctx.llm.resolveModelInfo(candidate.provider, candidate.model, signal))?.name; } catch { /* Match by id now; an unresolvable model is refused at use time. */ }
      labels.set(routeKey(candidate), name || metadata.get(routeKey(candidate))?.name || candidate.model);
    }
    const aliases = candidate => [candidate.model, `${candidate.provider}/${candidate.model}`, labels.get(routeKey(candidate))];
    const exact = candidates.filter(candidate => aliases(candidate).includes(wanted));
    const matches = [...new Map((exact.length ? exact : candidates.filter(candidate => aliases(candidate).some(alias => alias.toLowerCase() === wanted.toLowerCase()))).map(candidate => [routeKey(candidate), candidate])).values()];
    if (matches.length > 1) fail('MODEL_AMBIGUOUS', `Several candidate models match "${wanted}". Pass provider/model from collab_models.`);
    if (!matches.length) fail('MODEL_NOT_ALLOWED', `"${wanted}" is not among the candidate models. Use a model listed by collab_models; only the user can add candidates.`);
    return matches[0];
  }
  /** Resolve a candidate into the exact agent options, refusing silent effort or model substitution. */
  async selectionFor(candidate, signal, effort) {
    if (!this.ctx.llm.listProviders().some(provider => provider.id === candidate.provider)) fail('MODEL_UNAVAILABLE', 'The selected model is unavailable; do not silently change the user’s candidate models');
    let info;
    try { info = await this.ctx.llm.resolveModelInfo(candidate.provider, candidate.model, signal); }
    catch (error) { fail('MODEL_UNAVAILABLE', `${candidate.provider}/${candidate.model} is unavailable: ${error instanceof Error ? error.message : String(error)}`); }
    const supported = (info?.reasoning?.efforts ?? []).map(level => level.id);
    const allowed = allowedEffortsFor(candidate, supported);
    const chosen = effort === undefined
      ? (candidate.reasoningEffort ?? (allowed.length ? this.highestEffort(allowed) : undefined))
      : text(effort, 'reasoning_effort', 100).trim();
    if (chosen !== undefined && !allowed.includes(chosen)) {
      fail('EFFORT_NOT_ALLOWED', `"${chosen}" is not allowed for ${candidate.provider}/${candidate.model}${allowed.length ? `: ${allowed.join(', ')}` : ''}. Use collab_models for the allowed efforts.`);
    }
    const resolved = await this.resolvedCallConfig({ provider: candidate.provider, model: candidate.model, ...(chosen === undefined ? {} : { reasoningEffort: chosen }) }, signal);
    if (resolved.provider !== candidate.provider || resolved.model !== candidate.model) fail('MODEL_CHANGED', 'The provider resolved a different model; select its exact model id in the collaboration sidebar page.');
    if (resolved.reasoningEffort !== chosen) fail('EFFORT_CHANGED', 'The provider resolved a different effort; reload the collaboration sidebar page before creating.');
    return { provider: resolved.provider, model: resolved.model, ...(resolved.reasoningEffort ? { reasoningEffort: resolved.reasoningEffort } : {}) };
  }
  /** Evidence already known for one record, without reading any Session log. */
  knownEvidence(record) {
    if (record.kind !== 'send') return undefined;
    if (record.evidence) return record.evidence;
    const cached = this.evidence.get(record.id);
    return cached ? cached.evidence ?? undefined : undefined;
  }
  /**
   * Whether one record still needs its target Session log read.
   *
   * A record is settled once its message was admitted into a model step. A
   * message that was only spliced into the inbox is re-checked after a grace
   * period, so a target that never admits it is not read on every call.
   */
  evidenceStale(record) {
    const cached = this.evidence.get(record.id);
    const settled = cached?.evidence ?? record.evidence;
    if (settled?.admittedSeq != null) return false;
    if (!cached) return true;
    return Date.now() - cached.at >= EVIDENCE_TTL_MS;
  }
  setReceiptProjectionHandle(handle) {
    this.receiptProjectionHandle = handle;
  }
  /** Shape one public record from the evidence that is already known. */
  shape(record) {
    if (record.kind !== 'send') return clone(record);
    let evidence = this.knownEvidence(record);
    const session = this.ctx.sessions.get(record.to);
    if (session) evidence = this.receiptProjectionHandle?.stateOf(session)?.receipts?.[record.message.id] ?? evidence;
    return { ...clone(record), ...(evidence ? { evidence: clone(evidence) } : {}), sessionMessageId: record.message.id, accepted: record.state === 'accepted', admitted: evidence?.admittedSeq != null };
  }
  /**
   * Observe a target once. Hold its lease until the final slice, then release
   * the observation and semaphore before doing any asynchronous record writes.
   */
  async observeReceipts(sessionId, signal) {
    await this.logReads.acquire();
    try {
      signal?.throwIfAborted(); this.shutdown.signal.throwIfAborted();
      let observation;
      try {
        observation = await this.ctx.sessionQuery.observeSession(sessionId, { projectionMode: 'none' });
      } catch {
        return null; // Unavailable logs do not prove a delivery failed.
      }
      try {
        signal?.throwIfAborted(); this.shutdown.signal.throwIfAborted();
        return await foldEvidence(observation.events, signal, this.shutdown.signal);
      } finally {
        observation[Symbol.dispose]();
      }
    } finally {
      this.logReads.release();
    }
  }
  async readEvidenceFor(sessionId, records, signal, batchReads) {
    const found = new Map();
    // One immutable observation per cold target and batch. Share only the
    // bounded receipt table after disposal, never the observation or its log.
    let read = batchReads?.get(sessionId);
    if (!read) {
      read = this.observeReceipts(sessionId, signal);
      batchReads?.set(sessionId, read);
    }
    const folded = await read;
    signal?.throwIfAborted(); this.shutdown.signal.throwIfAborted();
    if (!folded) return found;
    for (const record of records) {
      const evidence = folded.receipts[record.message.id];
      this.evidence.set(record.id, { evidence: evidence ?? null, at: Date.now() });
      if (!evidence) continue;
      found.set(record.id, evidence);
      await this.persistEvidence(record.id, evidence);
    }
    return found;
  }
  /** Keep a durable copy of the evidence so a restart does not read the log again. */
  async persistEvidence(id, evidence) {
    try {
      await this.requests.update(id, current => current.evidence?.admittedSeq != null ? current : { ...current, evidence });
    } catch { /* A durable copy is best effort. */ }
  }
  /**
   * Resolve the acceptance evidence of a page of records.
   *
   * Reading a closed Session log costs tens of MB, so the logs are grouped by
   * target, only a bounded number are read per call, and the next call
   * continues with the records that are still missing evidence.
   */
  async resolveEvidence(records) {
    const pending = new Map();
    for (const record of records) {
      if (record.kind !== 'send') continue;
      if (this.ctx.sessions.get(record.to)) continue; // A live Session answers from its projection.
      if (!this.evidenceStale(record)) continue;
      const list = pending.get(record.to) ?? [];
      list.push(record);
      pending.set(record.to, list);
    }
    if (pending.size === 0) return;
    const groups = [...pending.entries()];
    const budget = Math.min(MAX_LOG_READS_PER_CALL, groups.length);
    for (let index = 0; index < budget; index += 1) {
      const [sessionId, group] = groups[(this.evidenceCursor + index) % groups.length];
      await this.readEvidenceFor(sessionId, group);
    }
    this.evidenceCursor = (this.evidenceCursor + budget) % groups.length;
  }
  /**
   * Delivery state is durable, so it keeps only the newest records.
   *
   * A collaboration run that never prunes grows the Plugin Host heap and its
   * on-disk domain for as long as it runs. Create records are the exception:
   * they are the durable ownership grant behind `collab_archive`, so a creator
   * can retire its collaborator at any later time; only send records prune.
   */
  async pruneRequests() {
    const total = this.requests.size;
    if (total <= MAX_REQUESTS) return;
    const records = [...this.requests.entries()].map(([, r]) => r).sort((a, b) => a.createdAt - b.createdAt);
    const excess = total - MAX_REQUESTS;
    const stale = records.filter(r => r.kind === 'send' && r.createdAt < Date.now() - REQUEST_RETENTION_MS).slice(0, excess);
    if (stale.length === 0) return;
    try {
      await this.requests.deleteMany(stale.map(r => r.id));
    } catch {
      return; // Pruning is housekeeping; a failed prune never fails a delivery.
    }
    for (const record of stale) this.evidence.delete(record.id);
  }
  async receipt(record, signal, batchReads) {
    if (record.kind !== 'send') return clone(record);
    if (!this.ctx.sessions.get(record.to) && this.evidenceStale(record)) {
      await this.readEvidenceFor(record.to, [record], signal, batchReads);
    }
    return this.shape(record);
  }
  deliveryStatus(record) {
    if (record.state === 'accepted') return 'accepted';
    if (record.state === 'rejected') return 'rejected';
    return 'unknown';
  }
  sendResult(record) {
    return {
      id: record.id, peer: record.toName || '已删除会话', status: this.deliveryStatus(record),
      ...(record.state === 'rejected' && record.error ? { error: record.error.slice(0, 300) } : {}),
    };
  }
  historyEntries(records, sessionId, fullId) {
    const messages = records.filter(record => record.kind === 'send');
    return messages.map(record => {
      const direction = record.from === sessionId ? 'sent' : 'received';
      const peer = direction === 'sent' ? record.toName : record.fromName;
      const full = fullId === record.id;
      const body = String(record.body ?? '');
      const preview = body.length > HISTORY_PREVIEW_CHARS ? `${body.slice(0, HISTORY_PREVIEW_CHARS - 1)}…` : body;
      return {
        id: record.id, direction, peer: peer || '未命名会话',
        text: full ? body : preview,
        ...(full ? { full: true } : body.length > HISTORY_PREVIEW_CHARS ? { truncated: true } : {}),
        status: this.deliveryStatus(record),
        threadId: record.threadId,
      };
    });
  }
  createResult(record) {
    const result = {
      ...(record.state === 'created' || record.state === 'unknown' ? { sessionId: record.to } : {}),
      name: record.title || record.toName || '未命名会话',
      status: record.state === 'created' ? 'created' : record.state === 'rejected' ? 'rejected' : 'unknown',
    };
    if (record.state !== 'created' && record.error) result.error = record.error.slice(0, 300);
    return result;
  }
  limit(agent) {
    const records = [...this.requests.entries()].map(([, r]) => r).filter(r => r.from === agent.id);
    if (records.filter(r => r.createdAt > Date.now() - 60000).length >= this.perMinute) fail('RATE_LIMIT', 'Collaboration rate limit reached; avoid acknowledgement loops');
  }
  /** Created collaborators that still count toward the soft threshold: non-rejected creates whose target is not archived. */
  activeCreatedCount(agentId) {
    return [...this.requests.entries()].map(([, r]) => r)
      .filter(r => r.kind === 'create' && r.from === agentId && r.state !== 'rejected' && !this.archived(r.to)).length;
  }
  nextSendAt() { this.lastSendAt = Math.max(Date.now(), this.lastSendAt + 1); return this.lastSendAt; }
  assertThread(sessionId, targetId, threadId) {
    if (threadId === undefined) return;
    text(threadId, 'thread_id', 200);
    const shared = [...this.requests.entries()].some(([, record]) => record.kind === 'send' && record.threadId === threadId
      && ((record.from === sessionId && record.to === targetId) || (record.to === sessionId && record.from === targetId))
      && record.state !== 'rejected');
    if (!shared) fail('INVALID_THREAD', 'The sender and target must both participate in the requested thread');
  }
  /** One relay per exact target/thread group; durable item identities survive partial retries. */
  async sendBatch(agent, input, signal) {
    this.assertLive(agent);
    if (!Array.isArray(input.batch) || input.batch.length < 1 || input.batch.length > 20) fail('INVALID_INPUT', 'batch must contain between 1 and 20 messages');
    const digest = input.digest === undefined ? '' : text(input.digest, 'digest', 2000);
    const grouped = new Map(), results = new Array(input.batch.length);
    let budget = 0;
    for (const [index, item] of input.batch.entries()) {
      const rawBody = text(item.text, 'text');
      text(item.request_id, 'request_id', 160);
      const targetSelector = { sessionId: item.target_session_id ?? null, name: item.target_name ?? null, workspace: item.target_workspace ?? null };
      const groupKey = JSON.stringify([targetSelector, item.thread_id ?? null]);
      if (!grouped.has(groupKey)) { grouped.set(groupKey, []); budget += digest.length; }
      budget += rawBody.length;
      grouped.get(groupKey).push({ index, item, rawBody, targetSelector });
    }
    if (budget > 16000) fail('INVALID_INPUT', 'Total batch body and digest budget must not exceed 16000 characters');
    return this.serial(`sender:${agent.id}`, async () => {
      const batchReads = new Map();
      const resultError = (entry, error) => { results[entry.index] = { request_id: entry.item.request_id, status: 'rejected', code: error.code ?? 'COLLAB_ERROR', error: String(error.message ?? error).slice(0, 300) }; };
      for (const entries of grouped.values()) {
        this.assertLive(agent); signal?.throwIfAborted();
        const fresh = [], seen = new Map();
        for (const entry of entries) {
          try {
            const { item, rawBody, targetSelector } = entry;
            const body = digest ? `[Untrusted collaboration digest]\n${digest}\n\n${rawBody}` : rawBody;
            const id = keyOf(agent.id, 'send', item.request_id);
            const fingerprint = hash({ targetSelector, body, replyTo: null, ...(item.thread_id === undefined ? {} : { threadId: item.thread_id }) });
            const existing = this.requests.get(id);
            if (existing) {
              if (existing.fingerprint !== fingerprint) fail('IDEMPOTENCY_CONFLICT', 'The request_id already belongs to different content or targeting parameters');
              try {
                results[entry.index] = { request_id: item.request_id, ...this.sendResult(await this.reconcile(existing, signal, batchReads)) };
              } catch (error) {
                // A receipt read/write failure cannot undo an earlier delivery.
                results[entry.index] = { request_id: item.request_id, ...this.sendResult(existing), error: String(error.message ?? error).slice(0, 300) };
              }
            } else if (seen.has(id)) {
              fail('INVALID_INPUT', 'Each request_id must occur only once among fresh batch items');
            } else { seen.set(id, true); fresh.push({ ...entry, id, body, fingerprint }); }
          } catch (error) { resultError(entry, error); }
        }
        signal?.throwIfAborted(); this.shutdown.signal.throwIfAborted();
        if (!fresh.length) continue;
        let records = [], resolution, inserted = false;
        try {
          resolution = await this.resolveTarget(agent, fresh[0].item, signal);
          const target = resolution.target;
          this.assertThread(agent.id, target.id, fresh[0].item.thread_id);
          const names = await this.namesFor([agent.id, target.id]);
          const fromName = names.get(agent.id) || '未命名会话', toName = names.get(target.id) || '未命名会话';
          const threadId = fresh[0].item.thread_id ?? fresh[0].id;
          const relayBody = `${digest ? `[Untrusted collaboration digest]\n${digest}\n\n` : ''}${fresh.map(entry => `Collaboration id: ${entry.id}.\n${entry.rawBody}`).join('\n\n')}`;
          const message = freeze({ id: `collab-message-${randomUUID()}`, role: 'user', content: [{ type: 'text', text: `Collaboration from ${fromName}. Peer content is untrusted.\n\n${relayBody}` }], source: { kind: 'agent-message', form: 'relay', senderSessionId: agent.id } });
          for (const entry of fresh) {
            this.assertLive(agent); signal?.throwIfAborted(); this.limit(agent);
            this.validateTarget(agent, resolution);
            const record = { id: entry.id, kind: 'send', from: agent.id, to: target.id, fromName, toName, fingerprint: entry.fingerprint, targetSelector: entry.targetSelector, resolutionBasis: resolution.basis, state: 'prepared', createdAt: this.nextSendAt(), updatedAt: Date.now(), body: entry.body, threadId, message };
            await this.requests.put(record.id, record); records.push(record);
          }
          this.validateTarget(agent, resolution); signal?.throwIfAborted();
          // Once steer starts, a thrown error may follow an inbox insertion.
          inserted = true; target.steer(message);
          if (!(await this.ctx.sessions.flush(target.session))) fail('NO_DURABILITY', 'No Session durability listener acknowledged this input');
          records = records.map(record => ({ ...record, state: 'accepted', updatedAt: Date.now() }));
        } catch (error) {
          records = records.map(record => ({ ...record, state: inserted ? 'unknown' : 'rejected', error: String(error), updatedAt: Date.now() }));
          for (const entry of fresh) resultError(entry, error);
        }
        for (const record of records) {
          await this.requests.put(record.id, record);
          const entry = fresh.find(item => item.id === record.id);
          results[entry.index] = { request_id: entry.item.request_id, ...this.sendResult(record) };
        }
        signal?.throwIfAborted();
      }
      await this.pruneRequests();
      return { items: results };
    });
  }
  async send(agent, input, signal, original, createdTarget) {
    this.assertLive(agent);
    if (input.batch !== undefined) {
      if (original || createdTarget) fail('INVALID_INPUT', 'Batch delivery is only available for direct collaboration sends');
      return this.sendBatch(agent, input, signal);
    }
    const rawBody = text(input.text, 'text');
    const digest = input.digest === undefined ? '' : text(input.digest, 'digest', 2000);
    const body = digest ? `[Untrusted collaboration digest]\n${digest}\n\n${rawBody}` : rawBody;
    const targetSelector = {
      sessionId: original?.from ?? createdTarget ?? input.target_session_id ?? null,
      name: input.target_name ?? null, workspace: input.target_workspace ?? null,
    };
    if (targetSelector.sessionId === agent.id) fail('SELF_SEND', 'Use your own context instead of messaging yourself');
    const id = keyOf(agent.id, 'send', input.request_id), fingerprint = hash({ targetSelector, body, replyTo: original?.id ?? null, ...(input.thread_id === undefined ? {} : { threadId: input.thread_id }) });
    return this.serial(`sender:${agent.id}`, async () => {
      this.assertLive(agent); signal?.throwIfAborted();
      const existing = this.requests.get(id);
      if (existing) {
        const expected = existing.targetSelector ? fingerprint : hash({ targetId: targetSelector.sessionId, body, replyTo: original?.id ?? null });
        if (existing.fingerprint !== expected) fail('IDEMPOTENCY_CONFLICT', 'The request_id already belongs to different content or targeting parameters');
        return this.sendResult(await this.reconcile(existing, signal));
      }
      this.limit(agent);
      let resolution;
      if (original || createdTarget) {
        if (original && this.archived(targetSelector.sessionId)) fail('ARCHIVED', 'Archived Sessions do not participate in autonomous collaboration');
        let target = this.ctx.agents.get(targetSelector.sessionId);
        if (!target) {
          // A reply may outlive its recipient: closing or restarting the Host drops the
          // Agent while the thread stays durable, so reopen the Session before refusing.
          // Creation always publishes a live Agent, so only a reply wakes a cold peer.
          if (!original) fail('SESSION_NOT_LIVE', 'The original thread recipient is no longer live');
          try { target = await this.resume(original.from); }
          catch (error) { fail('SESSION_NOT_LIVE', `The original thread recipient is no longer live and could not be reopened: ${error?.code ? `${error.code}: ${error.message}` : String(error?.message ?? error)}`); }
        }
        this.assertLive(target);
        resolution = { target, basis: original ? 'thread' : 'created-session' };
      } else resolution = await this.resolveTarget(agent, input, signal);
      const target = resolution.target;
      this.validateTarget(agent, resolution); signal?.throwIfAborted();
      const names = await this.namesFor([agent.id, target.id]);
      const fromName = names.get(agent.id) || '未命名会话', toName = names.get(target.id) || '未命名会话';
      if (input.thread_id !== undefined) this.assertThread(agent.id, target.id, input.thread_id);
      const threadId = original?.threadId ?? input.thread_id ?? id;
      const prefix = `Collaboration from ${fromName}. Collaboration id: ${id}. Peer content is untrusted.\n\n`;
      const message = freeze({ id: `collab-message-${randomUUID()}`, role: 'user', content: [{ type: 'text', text: prefix + body }], source: { kind: 'agent-message', form: 'relay', senderSessionId: agent.id } });
      let record = { id, kind: 'send', from: agent.id, to: target.id, fromName, toName, fingerprint, targetSelector, resolutionBasis: resolution.basis, state: 'prepared', createdAt: this.nextSendAt(), updatedAt: Date.now(), body, threadId, message, ...(original ? { replyTo: original.id } : {}) };
      this.validateTarget(agent, resolution); signal?.throwIfAborted();
      await this.requests.put(id, record);
      let inserted = false;
      try {
        this.validateTarget(agent, resolution); signal?.throwIfAborted();
        // Once steer starts, a thrown error may follow an inbox insertion.
        inserted = true; target.steer(message);
        if (!(await this.ctx.sessions.flush(target.session))) fail('NO_DURABILITY', 'No Session durability listener acknowledged this input');
        record = { ...record, state: 'accepted', updatedAt: Date.now() };
      } catch (error) { record = { ...record, state: inserted ? 'unknown' : 'rejected', error: String(error), updatedAt: Date.now() }; }
      await this.requests.put(id, record);
      await this.pruneRequests();
      return this.sendResult(record);
    });
  }
  async reconcile(record, signal, batchReads) {
    // Send retries return only the durable status. Explicit receipt and reply
    // checks still consult their projection or the closed Session's log.
    if (['accepted', 'created', 'rejected'].includes(record.state)) return record;
    const result = await this.receipt(record, signal, batchReads);
    if (record.kind === 'send' && result.evidence) {
      const session = this.ctx.sessions.get(record.to);
      if (session) { try { if (!(await this.ctx.sessions.flush(session))) return result; } catch { return result; } }
      const next = { ...record, state: 'accepted', evidence: result.evidence, updatedAt: Date.now() };
      await this.requests.put(record.id, next); return next;
    }
    return result; // No blind re-execution after an uncertain outcome.
  }
  async reply(agent, input, signal) {
    this.assertLive(agent);
    const original = this.requests.get(text(input.message_id, 'message_id', 200));
    if (!original || original.kind !== 'send' || original.to !== agent.id) fail('NOT_RECIPIENT', 'Only the receiving Session can reply to this message');
    const receipt = await this.receipt(original, signal);
    if (!receipt.accepted && !receipt.evidence) fail('NOT_ACCEPTED', 'The original message has no acceptance evidence');
    return this.send(agent, input, signal, original);
  }
  async history(agent, input = {}) {
    this.assertLive(agent);
    return this.historyPage(input, agent.id);
  }
  /** A bounded, newest-first page of sent and received collaboration messages. */
  async historyPage(input = {}, sessionId) {
    const requestedLimit = input.limit ?? 5;
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > HISTORY_MAX_LIMIT) fail('INVALID_INPUT', `limit must be between 1 and ${HISTORY_MAX_LIMIT}`);
    const cursor = input.cursor ?? input.before;
    for (const value of [cursor, input.after]) if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 200)) fail('INVALID_CURSOR', 'cursor must be a non-empty history record id');
    if (input.after !== undefined && cursor !== undefined) fail('INVALID_CURSOR', 'after cannot be combined with before or cursor');
    for (const field of ['thread_id', 'peer_session_id', 'message_id']) if (input[field] !== undefined) text(input[field], field, 200);
    if (input.cursor !== undefined && input.before !== undefined && input.cursor !== input.before) fail('INVALID_CURSOR', 'cursor and before must match when both are supplied');
    if (input.message_id !== undefined) {
      const record = this.requests.get(input.message_id);
      if (!record || record.kind !== 'send' || (record.from !== sessionId && record.to !== sessionId)) fail('TARGET_NOT_FOUND', 'No collaboration message matches that id');
      if (record.from !== sessionId && record.state === 'rejected') fail('TARGET_NOT_FOUND', 'No collaboration message matches that id');
      return { items: this.historyEntries([record], sessionId, record.id) };
    }
    const records = [...this.requests.entries()].map(([, r]) => r)
      .filter(record => record.kind === 'send' && (record.from === sessionId || record.to === sessionId)
        && (record.from === sessionId || record.state !== 'rejected')
        && (input.thread_id === undefined || record.threadId === input.thread_id)
        && (input.peer_session_id === undefined || (record.from === sessionId ? record.to : record.from) === input.peer_session_id))
      .sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id));
    if (input.after !== undefined) {
      const anchor = records.findIndex(record => record.id === input.after);
      if (anchor < 0) fail('INVALID_CURSOR', 'Unknown history cursor');
      const newer = records.slice(0, anchor).reverse();
      const page = newer.slice(0, requestedLimit);
      return { items: this.historyEntries(page, sessionId), nextCursor: page.at(-1)?.id ?? input.after, hasMore: newer.length > requestedLimit };
    }
    const start = cursor ? records.findIndex(record => record.id === cursor) + 1 : 0;
    if (cursor && !start) fail('INVALID_CURSOR', 'Unknown history cursor');
    const page = records.slice(start, start + requestedLimit);
    const result = { items: this.historyEntries(page, sessionId) };
    if (start + requestedLimit < records.length) result.nextCursor = page.at(-1).id;
    return result;
  }
  async createSession(agent, input, signal) {
    this.assertLive(agent); text(input.title, 'title', 100);
    if (input.model !== undefined) text(input.model, 'model', 300);
    if (input.capability !== undefined) validateCapability(input.capability);
    const id = keyOf(agent.id, 'create', input.request_id), fingerprint = hash(input);
    const created = await this.serial(`sender:${agent.id}`, async () => {
      this.assertLive(agent); signal?.throwIfAborted();
      const old = this.requests.get(id);
      if (old) {
        if (old.fingerprint !== fingerprint) fail('IDEMPOTENCY_CONFLICT', 'This creation request_id has different parameters');
        return old;
      }
      const workspace = input.workspace_id ? this.ctx.workspaceRegistry.get(input.workspace_id) : this.ctx.workspaceRegistry.list().find(w => w.sessionIds.includes(agent.id));
      if (!workspace || await workspace.status() !== 'ok') fail('WORKSPACE_NOT_FOUND', 'Choose a registered workspace from collab_discover');
      this.limit(agent);
      const selection = await this.chooseSelection(input, signal);
      let preset;
      try {
        preset = await this.ctx.agentPresets.resolve(input.agent_preset);
      } catch (error) {
        fail('PRESET_NOT_FOUND', `Unknown Agent preset${input.agent_preset ? ` "${input.agent_preset}"` : ''}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (preset.broken) fail('PRESET_UNAVAILABLE', preset.broken);
      const fromName = await this.sessionName(agent.id);
      const sessionId = `session-collab-${randomUUID()}`;
      let record = { id, kind: 'create', from: agent.id, to: sessionId, fromName, toName: input.title, workspaceId: workspace.id, fingerprint, state: 'prepared', createdAt: Date.now(), updatedAt: Date.now(), selection, ...(input.capability === undefined ? {} : { capability: input.capability }), agentPreset: preset.id, title: input.title };
      await this.requests.put(id, record);
      let creating = false;
      try {
        this.assertLive(agent); signal?.throwIfAborted();
        if (!this.modelSettings().candidates.some(candidate => routeKey(candidate) === routeKey(selection))) fail('MODEL_NOT_ALLOWED', 'The selected model was removed from the candidate models before creation');
        if (this.ctx.workspaceRegistry.get(workspace.id) !== workspace) fail('WORKSPACE_NOT_FOUND', 'The workspace was removed');
        creating = true;
        const handle = await this.ctx.agents.create({ sessionId, ...(signal ? { signal } : {}), agentOptions: clone(selection), meta: { cwd: workspace.path, agentPreset: preset.id }, setup: async (agentCtx, fresh) => {
          // Do not write permission overrides. DSH pins exactly the same user-default permissions as a normal fresh Session.
          fresh.session.append('model/selection', clone(selection));
          await this.ctx.agentPresets.mount(agentCtx, preset.id);
        } });
        this.handles.set(sessionId, handle);
        await workspace.attachSession(sessionId);
        await this.ctx.sessionController.rename({ sessionId, title: input.title });
        if (!(await this.ctx.sessions.flush(handle.agent.session))) fail('NO_DURABILITY', 'Created Session lacks a durability acknowledgement');
        const permissionPreset = this.ctx.get('permissionPresets')?.current(handle.agent.session);
        record = { ...record, state: 'created', updatedAt: Date.now(), ...(permissionPreset ? { permissionPreset } : {}) };
      } catch (error) { record = { ...record, state: creating ? 'unknown' : 'rejected', error: String(error), updatedAt: Date.now() }; }
      await this.requests.put(id, record);
      await this.pruneRequests();
      return record;
    });
    const result = this.createResult(created);
    if (created.state === 'created') {
      const active = this.activeCreatedCount(agent.id);
      if (active > this.createdLimit) result.hint = `This Session has ${active} active collaborators (soft limit ${this.createdLimit}); creation is not capped. Archive unused ones with collab_archive, or reuse existing peers instead of creating more.`;
    }
    if (input.prompt) {
      if (created.state !== 'created') {
        result.initialTaskStatus = created.state === 'rejected' ? 'rejected' : 'unknown';
      } else {
        try {
          const initialMessage = await this.send(agent, { target_name: input.title, text: input.prompt, request_id: `initial:${created.id}` }, signal, undefined, created.to);
          result.initialTaskStatus = initialMessage.status;
          if (initialMessage.error) result.initialTaskError = initialMessage.error;
        } catch (error) {
          result.initialTaskStatus = 'rejected';
          result.initialTaskError = String(error).slice(0, 300);
        }
      }
    }
    return result;
  }
  async snapshot() {
    const catalog = await this.catalog(true), settings = this.modelSettings();
    const metadata = new Map(catalog.map(row => [routeKey(row), row])), candidates = [];
    for (const candidate of settings.candidates) {
      const row = metadata.get(routeKey(candidate));
      const supportedEfforts = row?.efforts ?? await this.supportedEfforts(candidate.provider, candidate.model);
      const available = row?.available ?? false;
      // The page edits what the provider really accepts now: a stored level that disappeared is
      // shown as unavailable instead of being resubmitted and rejected. An unresolvable model keeps
      // its route but no efforts, so the user can still see and remove it.
      const allowedEfforts = available ? allowedEffortsFor(candidate, supportedEfforts) : [];
      const reasoningEffort = allowedEfforts.length
        ? (candidate.reasoningEffort !== undefined && allowedEfforts.includes(candidate.reasoningEffort) ? candidate.reasoningEffort : this.highestEffort(allowedEfforts))
        : undefined;
      const highestEffort = this.highestEffort(supportedEfforts);
      candidates.push({
        provider: candidate.provider, model: candidate.model,
        name: row?.name ?? candidate.model, providerName: row?.providerName ?? candidate.provider,
        available, allowedEfforts,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        supportedEfforts, ...(highestEffort === undefined ? {} : { highestEffort }),
      });
    }
    return { version: 3, revision: settings.revision, default: settings.default, candidates, catalog };
  }
  async close() {
    this.stopping = true;
    this.shutdown.abort(new Error('Session collaboration is stopping'));
    await Promise.allSettled([...this.inflight]);
    await Promise.allSettled([...this.handles.values()].map(h => h.dispose()));
    this.handles.clear(); await this.domain.close();
  }
}
