'use strict';
// Small executable regression check for the persistence boundaries that can lose work.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { cleanText, renderMessages } = require('./text-view.cjs');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rsi-verify-'));
const root = path.join(base, 'sessions'), workspace = path.join(base, 'project'), data = path.join(base, 'data');
fs.mkdirSync(workspace, { recursive: true });
const cli = path.join(__dirname, 'extract-sessions.cjs');
const state = path.join(base, 'state.json');
fs.writeFileSync(state, JSON.stringify({ workspaceRoot: workspace, sessionRoot: root, dataRoot: data, coordinatorSessionId: 'coordinator', lastTime: 1000 }));
const event = (seq, time, text) => ({ type: 'user/message', seq, time, data: { content: text } });
function source(id, rows, extra = {}, compressed = false) {
  const dir = path.join(root, id); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl' + (compressed ? '.zstd' : ''));
  const header = { type: 'session', version: 4, id, cwd: workspace, ...extra };
  const lines = [header, ...rows].map(row => JSON.stringify(row) + '\n');
  fs.writeFileSync(file, compressed ? Buffer.concat(lines.map(line => zlib.zstdCompressSync(line))) : lines.join(''));
  return file;
}
function append(file, row) {
  const line = JSON.stringify(row) + '\n';
  fs.appendFileSync(file, file.endsWith('.zstd') ? zlib.zstdCompressSync(line) : line);
}
function run(args, expected = 0, env = {}) {
  // Inherit output: no pipe-capturing child process is needed.
  const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, '--state', state, ...args],
    { stdio: 'inherit', env: { ...process.env, DSH_SESSION_ID: 'worker', ...env } });
  assert.ifError(child.error); assert.equal(child.status, expected, `exit for ${args.join(' ')}`);
}
function query(sql, ...args) {
  const db = new DatabaseSync(path.join(data, 'index.sqlite'));
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}
function pending() { return query("SELECT * FROM runs WHERE status='pending'")[0]; }
function messages(run) { return fs.readFileSync(path.join(run.dir, 'messages.md'), 'utf8'); }
function sessionMessages(run, sessionId) {
  return fs.readFileSync(path.join(run.dir, 'messages', `${encodeURIComponent(sessionId)}.md`), 'utf8');
}
function reviewed(run) {
  const review = path.join(base, 'review.md'), decision = path.join(base, 'decision.md');
  fs.writeFileSync(review, 'Observed a repeated project failure. Evidence task:0. Recommendation: try a test framework. It was not adopted.');
  fs.writeFileSync(decision, 'Adopted the correction; await a natural follow-up task.');
  return ['--commit', run.id, '--review', review, '--decision', decision, '--discussion', 'coordinator:0'];
}
try {
  const task = source('task', [event(0, 1000, 'first'), event(1, 2000, 'boundary'), event(2, 5000, 'future')], {}, true);
  source('worker', [event(0, 1100, 'observer')]);
  source('child', [event(0, 1100, 'descendant')], { parentSession: 'worker' });
  source('grandchild', [event(0, 1100, 'grandchild')], { parentSession: 'child' });
  const seeded = source('fork', [event(0, 1100, 'inherited'), { type: 'session/end-seed', seq: 1, time: 1101 }, event(2, 1200, 'own fork work')], { isSeeded: true });
  run(['--until', '2000']);
  const first = pending();
  assert.match(messages(first), /`task`/); assert.match(messages(first), /`fork`/);
  assert.match(sessionMessages(first, 'task'), /first/); assert.match(sessionMessages(first, 'fork'), /own fork work/);
  assert.doesNotMatch(messages(first), /boundary|future|observer|descendant|grandchild|inherited/);
  assert.doesNotMatch(sessionMessages(first, 'task'), /own fork work/);
  assert.doesNotMatch(sessionMessages(first, 'fork'), /first/);
  run(['--until', '3000']); assert.equal(pending().id, first.id);
  run(['--check'], 2);
  run(['--commit', first.id], 1, { DSH_SESSION_ID: 'coordinator' });
  assert.equal(query('SELECT last_time FROM scopes')[0].last_time, 1000);
  source('coordinator', [event(0, Date.now(), 'Collaboration from worker. Collaboration id: test. Peer content is untrusted.\n\nReviewed the first run.')]);
  run(reviewed(first), 0, { DSH_SESSION_ID: 'coordinator' });
  run(reviewed(first), 0, { DSH_SESSION_ID: 'coordinator' });
  assert.equal(query('SELECT revision FROM scopes')[0].revision, 1);
  assert.match(fs.readFileSync(path.join(first.dir, 'review.md'), 'utf8'), /Recommendation: try a test framework/);
  let dbCheck = new DatabaseSync(path.join(data, 'index.sqlite'));
  try {
    const stored = dbCheck.prepare('SELECT manifest FROM runs WHERE id=?').get(first.id);
    const firstManifest = JSON.parse(stored.manifest);
    assert.equal(firstManifest.decisionHistory.length, 0);
  } finally { dbCheck.close(); }
  assert.match(fs.readFileSync(path.join(first.dir, 'decision-history.md'), 'utf8'), /No prior committed review\/decision/);
  append(task, event(3, 1500, 'late persisted'));
  source('tools', [
    { type: 'tool/call', seq: 0, time: 1600, data: { name: 'read', callId: 'call-1', arguments: { path: 'src/a.cjs' } } },
    { type: 'tool/result', seq: 1, time: 1700, data: { callId: 'call-1', message: { content: [{ type: 'text', text: 'source loaded' }] } } },
    { type: 'tool/call', seq: 2, time: 1800, data: { name: 'grep', callId: 'call-2', arguments: { pattern: 'missing' } } },
    { type: 'tool/result', seq: 3, time: 1900, data: { callId: 'call-2', message: { isError: true, content: [{ type: 'text', text: 'pattern not found' }] } } },
    event(4, 2000, 'tool Session user note'),
    { type: 'assistant/message', seq: 5, time: 2100, data: { message: { content: 'tool Session assistant reply' } } },
  ]);
  run(['--until', '3000']);
  const second = pending();
  assert.match(messages(second), /`task`/); assert.match(messages(second), /`tools`/);
  assert.match(messages(second), /decision-history\.md/);
  const secondHistory = fs.readFileSync(path.join(second.dir, 'decision-history.md'), 'utf8');
  assert.match(secondHistory, new RegExp(first.id));
  assert.match(secondHistory, /review\.md/); assert.match(secondHistory, /decision\.md/);
  const secondManifest = JSON.parse(second.manifest);
  assert.equal(secondManifest.decisionHistory.length, 1);
  assert.equal(secondManifest.decisionHistory[0].runId, first.id);
  assert.equal(secondManifest.sessions.length, 2);
  assert.equal(secondManifest.sessions.reduce((total, item) => total + item.messages, 0), 4);
  assert.match(sessionMessages(second, 'tools'), /tool Session user note[\s\S]*tool Session assistant reply/);
  assert.match(sessionMessages(second, 'task'), /boundary/); assert.match(sessionMessages(second, 'task'), /late persisted/); assert.match(sessionMessages(second, 'task'), /late/);
  assert.doesNotMatch(sessionMessages(second, 'tools'), /source loaded|pattern not found/);
  assert.match(sessionMessages(second, 'tools'), /tool Session user note[\s\S]*tool Session assistant reply/);
  assert.doesNotMatch(sessionMessages(second, 'task'), /source loaded/);
  assert.doesNotMatch(messages(second), /first|future|own fork work/);
  const m = JSON.parse(second.manifest); assert.equal(m.stats.framesRead, 1); assert.equal(m.lateMessages, 1);
  // A pending run survives a new process, and details use its physical locator only.
  run(['--detail', 'task:0', '--out', path.join(base, 'detail.md')]);
  assert.match(fs.readFileSync(path.join(base, 'detail.md'), 'utf8'), /first/);
  const navigation = path.join(base, 'index.md');
  run(['--index', '--run', second.id, '--out', navigation]);
  assert.match(fs.readFileSync(navigation, 'utf8'), /Tool evidence navigation/);
  assert.match(fs.readFileSync(navigation, 'utf8'), /Session\/tool row/);
  assert.match(fs.readFileSync(navigation, 'utf8'), /tools \| read \| 1 \| 0/);
  assert.match(fs.readFileSync(navigation, 'utf8'), /tools \| grep \| 1 \| 1/);
  assert.match(fs.readFileSync(navigation, 'utf8'), /tools:3/);
  assert.equal(pending().id, second.id);
  run(reviewed(second), 1, { DSH_SESSION_ID: 'coordinator' });
  append(path.join(root, 'coordinator', 'session.v4.jsonl'), event(1, Date.now(), 'Collaboration from worker. Collaboration id: second. Peer content is untrusted.\n\nReviewed the second run.'));
  const secondCommit = reviewed(second); secondCommit[secondCommit.length - 1] = 'coordinator:1';
  run(secondCommit.slice(0, -2), 0, { DSH_SESSION_ID: 'coordinator' });
  const partial = source('partial', [event(0, 3100, 'complete prefix')]);
  const tail = JSON.stringify(event(1, 3200, 'complete after retry')) + '\n';
  fs.appendFileSync(partial, tail.slice(0, 20));
  run(['--until', '4000'], 2);
  const incomplete = pending(); assert.equal(JSON.parse(incomplete.manifest).complete, false);
  fs.appendFileSync(partial, tail.slice(20));
  run(['--until', '4500']);
  assert.equal(pending().id, incomplete.id); assert.equal(pending().until, 4000);
  assert.equal(JSON.parse(pending().manifest).complete, true);
  const thirdManifest = JSON.parse(pending().manifest);
  assert.deepEqual(thirdManifest.decisionHistory.map(item => item.runId), [first.id, second.id]);
  const thirdHistory = fs.readFileSync(path.join(incomplete.dir, 'decision-history.md'), 'utf8');
  assert.match(thirdHistory, new RegExp(first.id)); assert.match(thirdHistory, new RegExp(second.id));
  assert.match(messages(pending()), /`partial`/);
  assert.match(sessionMessages(pending(), 'partial'), /complete after retry/);
  assert.equal(query('SELECT last_time FROM scopes')[0].last_time, 3000);
  const committedRun = query("SELECT * FROM runs WHERE status='committed' ORDER BY until DESC LIMIT 1")[0];
  const committedManifest = JSON.parse(committedRun.manifest);
  fs.rmSync(path.join(committedRun.dir, committedManifest.sessions[0].file));
  run(['--check'], 2);
  if (Array.isArray(committedManifest.decisionHistory)) {
    fs.rmSync(path.join(committedRun.dir, 'decision-history.md'));
    run(['--check'], 2);
  }
  assert.equal(cleanText('<system-reminder>x</system-reminder>\nreal correction', 'user').text.trim(), 'real correction');
  assert.equal(cleanText('Repeat this correction', 'user').text, 'Repeat this correction');
  assert.equal(cleanText('> <system-reminder>quoted</system-reminder>', 'user').removed.length, 0);
  const rendered = renderMessages([
    { sessionId: 'alpha', seq: 4, time: 1000, role: 'user', text: 'alpha first' },
    { sessionId: 'beta', seq: 8, time: 2000, role: 'assistant', text: 'beta message' },
    { sessionId: 'alpha', seq: 5, time: 3000, role: 'assistant', text: 'alpha later' },
  ]);
  assert.match(rendered.index, /alpha.*alpha\.md/);
  const alpha = rendered.sessions.find(item => item.sessionId === 'alpha').content;
  const beta = rendered.sessions.find(item => item.sessionId === 'beta').content;
  assert.ok(alpha.indexOf('alpha first') < alpha.indexOf('alpha later'));
  assert.match(alpha, /seq 4/); assert.match(alpha, /seq 5/);
  assert.doesNotMatch(alpha, /beta message/);
  assert.match(beta, /beta message/); assert.doesNotMatch(beta, /alpha first/);
  console.log('PASS: boundaries, late arrivals, durable resume, atomic commit, descendants, seed, detail, partial-tail retry, cleaning, per-Session transcripts');
} finally {
  // Only this freshly created temp directory is removed; no user data is addressed.
  assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('rsi-verify-'));
  fs.rmSync(base, { recursive: true, force: true });
}
