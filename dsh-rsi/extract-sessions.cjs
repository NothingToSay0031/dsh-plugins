'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const I = require('./session-index.cjs');
const { renderMessages, cleanText } = require('./text-view.cjs');
const { detail: readDetail } = I;

const HELP = `RSI — Node.js 24+
  node extract-sessions.cjs --workspace <absolute path> --since <ISO|ms> [--until <ISO|ms>]
  node extract-sessions.cjs --session <id> --since <ISO|ms> [--until <ISO|ms>]
  node extract-sessions.cjs --state <config.json> [--until <ISO|ms>]
  node extract-sessions.cjs --state <config.json> --index [--run <id>]
  node extract-sessions.cjs --state <config.json> --detail <sessionId:seq[:block]> ...
  node extract-sessions.cjs --state <config.json> --status | --check
  node extract-sessions.cjs --state <config.json> --commit <runId> --review <file> --decision <file> [--discussion <sessionId:seq>]
Options: --session-root <path> (default ~/.dsh/sessions), --data <directory>, --out <new run directory>,
         --worker <RSI Session ID>, --exclude-session <id> (repeatable, includes descendants)
Default output includes a messages.md Session index and one chronological messages/<encoded Session ID>.md transcript per Session. --index writes compact Session/tool navigation and structured-error refs; --detail retrieves full events or blocks.
--state reserves/resumes one pending run; only --commit advances progress in an atomic transaction.
--check exits 2 while work remains or committed artifacts are missing.`;

function argsOf(argv) {
  const args = {};
  const flags = new Set(['index', 'status', 'check']);
  const values = new Set(['workspace', 'session', 'since', 'until', 'state', 'session-root', 'data', 'out', 'exclude-session', 'detail', 'worker', 'run', 'commit', 'review', 'decision', 'discussion']);
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    if (key === 'help' || argv[i] === '-h') return { help: true };
    if (flags.has(key)) { args[key] = true; continue; }
    if (!values.has(key) || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Unknown or incomplete option: ${argv[i]}`);
    const value = argv[++i];
    if (key === 'detail' || key === 'exclude-session') (args[key] ??= []).push(value);
    else args[key] = value;
  }
  if (args.workspace && args.session) throw new Error('Choose --workspace or --session');
  if ([args.index, args.status, args.check, Boolean(args.detail), Boolean(args.commit)].filter(Boolean).length > 1) throw new Error('Choose one action');
  return args;
}

function time(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const number = typeof value === 'number' || /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  if (!Number.isSafeInteger(number) || number < 0 || !Number.isFinite(new Date(number).getTime())) throw new Error(`Invalid timestamp: ${value}`);
  return number;
}

function inside(file, root) {
  const relative = path.relative(path.resolve(root), path.resolve(file));
  return relative === '' || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function atomicWrite(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  const fd = fs.openSync(temporary, 'wx');
  try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, file);
}

function saveJson(file, data) { atomicWrite(file, JSON.stringify(data, null, 2) + '\n'); }
function iso(number) { return new Date(number).toISOString(); }
function stats() { return { bytesRead: 0, framesRead: 0, eventsAdded: 0, sessionsSkipped: 0 }; }
function readRun(db, id, scope) {
  const run = id ? db.prepare('SELECT * FROM runs WHERE id=?').get(id)
    : db.prepare("SELECT * FROM runs WHERE scope=? ORDER BY created DESC LIMIT 1").get(scope);
  if (!run || scope && run.scope !== scope) throw new Error('Run not found in this scope');
  return run;
}

function visibleRows(db, runId) {
  return db.prepare(`SELECT e.* FROM run_events r JOIN events e USING(session_id,seq) WHERE r.run_id=? ORDER BY e.time,e.session_id,e.seq`).all(runId);
}

function selection(db, scope, excluded, since, until, incremental) {
  const query = incremental
    ? `SELECT e.* FROM events e WHERE time>=? AND time<? AND NOT EXISTS
       (SELECT 1 FROM run_events re JOIN runs r ON r.id=re.run_id WHERE re.session_id=e.session_id AND re.seq=e.seq AND r.scope=? AND r.status='committed')
       ORDER BY time,session_id,seq`
    : 'SELECT * FROM events WHERE time>=? AND time<? ORDER BY time,session_id,seq';
  const rows = incremental ? db.prepare(query).all(since, until, scope) : db.prepare(query).all(since, until);
  return rows.filter(row => !excluded.has(row.session_id));
}

function buildDecisionHistory(db, run, manifest) {
  const decisions = db.prepare("SELECT id,since,until,dir,report,decision FROM runs WHERE scope=? AND status='committed' ORDER BY until,id").all(run.scope);
  const lines = ['# Committed review and decision history', '',
    'All previously committed reviews and coordinator decisions for this scope, oldest first. During the one-time history migration, inspect each pair and disposition every prior recommendation/adopted lesson: applied with evidence, still active/unverified, superseded/rejected, no longer applicable, or unable to assess. Carry forward only active or unresolved lessons in the latest decision register. Later rounds review that complete register and trace its sources here, rather than rereading all historical reports.', '',
    '| Run | Window | Review (recommendations/evidence) | Coordinator decision |', '|---|---|---|---|'];
  const history = decisions.map(item => {
    const reviewFile = item.report || path.join(item.dir, 'review.md');
    const decisionFile = item.decision || path.join(item.dir, 'decision.md');
    const reviewRelative = path.relative(run.dir, reviewFile).split(path.sep).join('/');
    const decisionRelative = path.relative(run.dir, decisionFile).split(path.sep).join('/');
    lines.push(`| ${item.id} | [${iso(item.since)}, ${iso(item.until)}) | [Read review](<${reviewRelative}>) | [Read decision](<${decisionRelative}>) |`);
    return { runId: item.id, since: iso(item.since), until: iso(item.until), review: reviewRelative, decision: decisionRelative };
  });
  if (!history.length) lines.push('| — | — | — | No prior committed review/decision |');
  manifest.decisionHistory = history;
  return lines.join('\n') + '\n';
}

function persistRun(db, run, rows, manifest) {
  const messages = [], suppressed = {};
  for (const row of rows) {
    if (!row.role) continue;
    const meta = JSON.parse(row.parts);
    for (const reason of meta.removed) suppressed[reason] = (suppressed[reason] || 0) + 1;
    if (!row.text?.trim()) continue;
    messages.push({ sessionId: row.session_id, seq: row.seq, time: row.time, role: row.role, text: row.text, late: row.time < run.since });
  }
  manifest.messages = messages.length; manifest.suppressed = suppressed;
  manifest.lateMessages = messages.filter(row => row.late).length;
  const previous = db.prepare("SELECT decision FROM runs WHERE scope=? AND status='committed' ORDER BY until DESC LIMIT 1").get(run.scope);
  manifest.previousDecision = previous?.decision || null;
  const historyContent = buildDecisionHistory(db, run, manifest);
  const rendered = renderMessages(messages);
  manifest.sessions = rendered.sessions.map(session => ({ id: session.sessionId, messages: session.count, file: `messages/${session.fileName}` }));
  const transcriptRoot = path.join(run.dir, 'messages');
  fs.mkdirSync(transcriptRoot, { recursive: true });
  for (const session of rendered.sessions) atomicWrite(path.join(transcriptRoot, session.fileName), session.content + '\n');
  const header = `# Messages index\n\nRun: ${run.id}\nWindow: [${iso(run.since)}, ${iso(run.until)})\n${previous?.decision ? `Previous decision: [read](<${previous.decision.split(path.sep).join('/')}>)\n` : ''}Decision history: [all prior committed reviews and decisions](<decision-history.md>)\n${manifest.lateMessages ? `Late arrivals: ${manifest.lateMessages}\n` : ''}\n`;
  atomicWrite(path.join(run.dir, 'decision-history.md'), historyContent);
  atomicWrite(path.join(run.dir, 'messages.md'), header + rendered.index + '\n');
  saveJson(path.join(run.dir, 'manifest.json'), manifest);
  const put = db.prepare('INSERT INTO run_events(run_id,session_id,seq) VALUES(?,?,?)');
  for (const row of rows) put.run(run.id, row.session_id, row.seq);
  db.prepare('UPDATE runs SET manifest=? WHERE id=?').run(JSON.stringify(manifest), run.id);
  return messages.length;
}

function register(db, scope, ids) {
  if (!ids.length) return;
  I.exclusionClosure(db, scope, ids);
}

function renderIndex(db, run, file) {
  const events = visibleRows(db, run.id);
  const calls = events.filter(event => event.type === 'tool/call');
  const results = new Map(events.filter(event => event.type === 'tool/result' && event.call_id)
    .map(event => [`${event.session_id}:${event.call_id}`, event]));
  const groups = new Map();
  let errors = 0, unpaired = 0;
  for (const call of calls) {
    const key = `${call.session_id}:${call.name || 'unknown'}`;
    const group = groups.get(key) || { session: call.session_id, name: call.name || 'unknown', count: 0, first: null, last: null, failed: 0, failures: [] };
    const ref = `${call.session_id}:${call.seq}`;
    group.count++;
    group.first ||= ref;
    group.last = ref;
    const result = results.get(`${call.session_id}:${call.call_id}`);
    if (!result) unpaired++;
    else {
      const detail = readDetail(db, `${result.session_id}:${result.seq}`).content;
      if (detail?.error || detail?.message?.isError) {
        group.failed++; errors++;
        if (group.failures.length < 5) group.failures.push(`${result.session_id}:${result.seq}`);
      }
    }
    groups.set(key, group);
  }
  const rows = [...groups.values()].sort((a, b) => a.session.localeCompare(b.session) || b.count - a.count || a.name.localeCompare(b.name));
  const lines = [`# Tool evidence navigation`, `Run: ${run.id}`, `Tool calls: ${calls.length}; paired results: ${calls.length - unpaired}; structured errors: ${errors}; session/tool groups: ${rows.length}`, '',
    'This is a compact navigation map, not a transcript or event timeline. Each Session/tool row shows counts, first/last call and up to five structured-error result refs. Use `--detail sessionId:seq` for exact events; use the time-ordered messages for cross-Session chronology.', '',
    'Rows are sorted by Session then descending call volume, not by time.', '',
    '| Session | Tool | Calls | Errors | First call | Last call | Error result refs (up to 5) |', '|---|---|---:|---:|---|---|---|'];
  for (const row of rows) lines.push(`| ${row.session} | ${row.name} | ${row.count} | ${row.failed} | ${row.first} | ${row.last} | ${row.failures.join(', ') || '—'} |`);
  atomicWrite(file, lines.join('\n') + '\n');
  return rows.length;
}

function writeDetails(db, args, data, metrics) {
  const details = args.detail.map(ref => I.detail(db, ref, metrics));
  const out = path.resolve(args.out || path.join(data, 'details', `${Date.now()}-${randomUUID().slice(0, 6)}.md`));
  atomicWrite(out, details.map(item => `# ${item.ref} ${item.type}\n\n\`\`\`json\n${JSON.stringify(item.content, null, 2)}\n\`\`\`\n`).join('\n'));
  console.log(`Saved ${details.length} details: ${out}\nRead ${metrics.bytesRead} bytes, ${metrics.framesRead} frames`);
}

function writeProgress(db, scope, configFile, data) {
  const state = db.prepare('SELECT * FROM scopes WHERE id=?').get(scope);
  const pending = db.prepare("SELECT id,dir,worker FROM runs WHERE scope=? AND status='pending'").all(scope);
  saveJson(path.join(data, 'progress.json'), { config: configFile, lastTime: state ? iso(state.last_time) : null, revision: state?.revision || 0, pending });
}

function commit(db, scope, config, args, data, configFile) {
  const run = readRun(db, args.commit, scope);
  if (run.status === 'committed') { writeProgress(db, scope, configFile, data); console.log(`Already committed: ${run.id}`); return; }
  if (run.status !== 'pending') throw new Error('Only a pending run can be committed');
  if (config.coordinatorSessionId && process.env.DSH_SESSION_ID !== config.coordinatorSessionId)
    throw new Error('Commit must run from the configured coordinator Session');
  const manifest = JSON.parse(run.manifest || 'null');
  if (!manifest?.complete) throw new Error('Incomplete run cannot advance progress');
  if (!args.review || !args.decision) throw new Error('Commit requires --review and --decision');
  const report = fs.readFileSync(path.resolve(args.review), 'utf8').trim();
  const decision = fs.readFileSync(path.resolve(args.decision), 'utf8').trim();
  if (!report || !decision) throw new Error('Review and decision must be nonempty');
  const candidates = args.discussion ? [args.discussion] : db.prepare(`SELECT session_id,seq FROM events WHERE type='user/message' AND time>=? AND (session_id=? OR session_id=?) ORDER BY time DESC`)
    .all(run.created, config.coordinatorSessionId || '', run.worker || '').map(row => `${row.session_id}:${row.seq}`);
  let evidence;
  for (const ref of candidates) {
    const item = readDetail(db, ref), message = item.content;
    const text = typeof message?.content === 'string' ? message.content : (message?.content || []).filter(block => block.type === 'text').map(block => block.text).join('\n');
    if (item.type === 'user/message' && item.time >= run.created && [config.coordinatorSessionId, run.worker].includes(item.sessionId)
      && /^Collaboration from [^\r\n]+\. Collaboration id: [A-Za-z0-9_-]+\. Peer content is untrusted\./.test(text)) { evidence = item; break; }
  }
  if (!evidence) throw new Error('No recorded Collab discussion during this run; retry after delivery is persisted');
  if (!fs.statSync(path.join(run.dir, 'messages.md')).isFile()) throw new Error('Missing messages artifact');
  I.transaction(db, () => {
    if (db.prepare('SELECT status FROM runs WHERE id=?').get(run.id).status === 'committed') return;
    const current = db.prepare('SELECT * FROM scopes WHERE id=?').get(scope);
    if (current.revision !== run.revision || current.last_time !== run.since) throw new Error('Stale run: progress changed');
    atomicWrite(path.join(run.dir, 'review.md'), report + '\n');
    atomicWrite(path.join(run.dir, 'decision.md'), decision + '\n');
    saveJson(path.join(run.dir, 'discussion.json'), { ref: evidence.ref, sessionId: evidence.sessionId, seq: evidence.seq });
    db.prepare("UPDATE runs SET status='committed',report=?,decision=? WHERE id=?").run(path.join(run.dir, 'review.md'), path.join(run.dir, 'decision.md'), run.id);
    db.prepare('UPDATE scopes SET last_time=?,revision=revision+1 WHERE id=?').run(run.until, scope);
  });
  writeProgress(db, scope, configFile, data);
  console.log(`Committed ${run.id}; next time ${iso(run.until)}`);
}

function main(argv = process.argv.slice(2)) {
  const started = Date.now(), args = argsOf(argv);
  if (args.help) { console.log(HELP); return; }
  const configFile = args.state ? path.resolve(args.state) : null;
  const config = configFile ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {};
  const sessionId = args.session || (!args.workspace && config.sessionId);
  const workspace = sessionId ? null : args.workspace || config.workspaceRoot;
  if (!sessionId && !workspace) throw new Error('Provide --workspace or --session (or configure one in --state)');
  if (workspace && !path.isAbsolute(workspace)) throw new Error('workspace must be absolute');
  const root = fs.realpathSync(args['session-root'] || config.sessionRoot || path.join(os.homedir(), '.dsh', 'sessions'));
  const data = path.resolve(args.data || config.dataRoot || path.join(workspace || process.cwd(), '.rsi'));
  const db = I.openIndex(path.join(data, 'index.sqlite'));
  const scope = configFile || JSON.stringify({ root, workspace, sessionId });
  const selector = JSON.stringify({ root, workspace: workspace || null, sessionId: sessionId || null });
  try {
    const prior = db.prepare('SELECT * FROM scopes WHERE id=?').get(scope);
    if (prior && prior.selector !== selector) throw new Error('Scope changed; use a separate state/data directory');
    if (args.status || args.check) {
      const pending = db.prepare("SELECT id,status,dir FROM runs WHERE scope=? AND status='pending'").all(scope);
      console.log(JSON.stringify({ lastTime: prior ? iso(prior.last_time) : null, pending }, null, 2));
      if (args.check) {
        const problems = [];
        if (!prior) problems.push('No initialized progress');
        if (pending.length) problems.push('Pending review remains');
        for (const run of db.prepare("SELECT * FROM runs WHERE scope=? AND status='committed'").all(scope)) {
          if (!JSON.parse(run.manifest || 'null')?.complete) problems.push(`${run.id}: incomplete manifest`);
          const runManifest = JSON.parse(run.manifest || 'null');
          for (const name of ['messages.md', 'review.md', 'decision.md', 'discussion.json']) {
            try { if (!fs.readFileSync(path.join(run.dir, name), 'utf8').trim()) throw new Error('empty'); }
            catch { problems.push(`${run.id}: missing/empty ${name}`); }
          }
          if (Array.isArray(runManifest?.decisionHistory)) {
            try { if (!fs.readFileSync(path.join(run.dir, 'decision-history.md'), 'utf8').trim()) throw new Error('empty'); }
            catch { problems.push(`${run.id}: missing/empty decision-history.md`); }
          }
          const sessionFiles = runManifest?.sessions || [];
          for (const session of sessionFiles) {
            try { if (!fs.readFileSync(path.join(run.dir, session.file), 'utf8').trim()) throw new Error('empty'); }
            catch { problems.push(`${run.id}: missing/empty ${session.file}`); }
          }
        }
        if (problems.length) { console.error(problems.join('\n')); process.exitCode = 2; }
      }
      return;
    }
    const preparing = !args.detail && !args.index && !args.commit;
    const observer = preparing ? args.worker || (configFile ? process.env.DSH_SESSION_ID : null) : null;
    if (configFile && preparing && !observer) throw new Error('Provide --worker outside DSH');
    const roots = [...(config.excludeSessionIds || []), ...(args['exclude-session'] || []), ...(observer ? [observer] : [])];
    register(db, scope, roots);
    const pending = configFile ? db.prepare("SELECT * FROM runs WHERE scope=? AND status='pending'").get(scope) : null;
    if (pending?.manifest && JSON.parse(pending.manifest).complete && !args.detail && !args.index && !args.commit) {
      console.log(`Resume pending ${pending.id}: ${path.join(pending.dir, 'messages.md')}\nWrite review/decision, then --commit. Progress has not advanced.`); return;
    }
    if (args.index) {
      const run = readRun(db, args.run, scope), out = path.resolve(args.out || path.join(run.dir, 'index.md'));
      console.log(`Saved ${renderIndex(db, run, out)} references: ${out}`); return;
    }
    if (args.detail && args.detail.every(ref => {
      const match = /^(.*?):(\d+)(?::\d+)?$/.exec(ref);
      return match && db.prepare('SELECT 1 FROM events WHERE session_id=? AND seq=?').get(match[1], Number(match[2]));
    })) {
      writeDetails(db, args, data, stats()); return;
    }
    const catalog = I.catalog(db, root);
    const excluded = I.exclusionClosure(db, scope, roots);
    const metrics = stats(), failures = [...catalog.errors];
    const matches = entry => sessionId ? entry.header.id === sessionId : entry.header.cwd && inside(entry.header.cwd, workspace);
    const entries = catalog.entries.filter(entry => matches(entry) && !excluded.has(entry.header.id));
    const wanted = new Set((args.detail || []).map(ref => ref.split(':')[0]));
    const participants = args.commit ? new Set([config.coordinatorSessionId, readRun(db, args.commit, scope).worker]) : null;
    const syncing = args.commit ? catalog.entries.filter(entry => participants.has(entry.header.id))
      : args.detail ? catalog.entries.filter(entry => wanted.has(entry.header.id)) : entries;
    for (const entry of syncing) {
      try { I.syncSession(db, entry, metrics, cleanText); }
      catch (error) { failures.push({ sessionId: entry.header.id, file: entry.file, error: error.message }); }
    }
    if (args.commit) { commit(db, scope, config, args, data, configFile); return; }
    if (args.detail) { writeDetails(db, args, data, metrics); return; }
    const since = prior ? prior.last_time : time(args.since ?? config.lastTime, 0), until = time(args.until, started);
    if (until < since) throw new Error('until must be >= since');
    if (prior && args.since && time(args.since) !== prior.last_time) throw new Error('--since must match committed progress; use a separate state for historical queries');
    if (sessionId && !catalog.entries.some(matches)) failures.push({ sessionId, error: 'Session not found' });
    const scopeIds = new Set(entries.map(entry => entry.header.id));
    const { run, count } = I.transaction(db, () => {
    let run;
    if (configFile) run = (() => {
      let state = db.prepare('SELECT * FROM scopes WHERE id=?').get(scope);
      if (!state) { db.prepare('INSERT INTO scopes(id,selector,origin,last_time) VALUES(?,?,?,?)').run(scope, selector, since, since); state = { revision: 0, origin: since, last_time: since }; }
      if (until < state.last_time) throw new Error('until precedes newly committed progress; retry');
      const active = db.prepare("SELECT * FROM runs WHERE scope=? AND status='pending'").get(scope);
      if (active) {
        if (active.manifest && JSON.parse(active.manifest).complete) throw new Error(`Run already prepared: ${active.id}; resume it`);
        db.prepare('DELETE FROM run_events WHERE run_id=?').run(active.id);
        return { ...active, origin: state.origin };
      }
      const id = `${started}-${randomUUID().slice(0, 8)}`, dir = path.resolve(args.out || path.join(data, 'runs', id));
      if (fs.existsSync(dir)) throw new Error('Output run directory already exists');
      db.prepare('INSERT INTO runs(id,scope,since,until,revision,status,dir,worker,created) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(id, scope, state.last_time, until, state.revision, 'pending', dir, observer || null, started);
      return { id, scope, since: state.last_time, until, revision: state.revision, dir, origin: state.origin };
    })();
    else {
      const id = `${started}-${randomUUID().slice(0, 8)}`, dir = path.resolve(args.out || path.join(data, 'runs', id));
      if (fs.existsSync(dir)) throw new Error('Output run directory already exists');
      run = { id, scope, since, until, dir, origin: since };
      db.prepare('INSERT INTO runs(id,scope,status,dir,since,until,created) VALUES(?,?,?,?,?,?,?)').run(id, scope, 'query', dir, since, until, started);
    }
    const rows = selection(db, scope, excluded, run.origin, run.until, Boolean(configFile)).filter(row => scopeIds.has(row.session_id));
    const manifest = { runId: run.id, scope: selector, since: iso(run.since), until: iso(run.until), complete: failures.length === 0,
      stats: metrics, sources: entries.length, excluded: excluded.size, failures };
    const count = persistRun(db, run, rows, manifest);
    return { run, count };
    });
    if (configFile) writeProgress(db, scope, configFile, data);
    console.log(`Saved ${count} messages: ${path.join(run.dir, 'messages.md')}\nRun ${run.id}; ${failures.length} gaps; read ${metrics.bytesRead} bytes / ${metrics.framesRead} frames, skipped ${metrics.sessionsSkipped} unchanged sessions.\n${configFile ? 'Pending review; progress unchanged until --commit.' : 'Query only; no review progress changed.'}`);
    if (failures.length) process.exitCode = 2;
  } finally { db.close(); }
}

if (require.main === module) { try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; } }
module.exports = { main, time, atomicWrite };
