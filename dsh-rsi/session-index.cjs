'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const CANONICAL = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/;

function openIndex(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version !== 0 && version !== 1) { db.close(); throw new Error(`Unsupported index schema ${version}`); }
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=10000; PRAGMA user_version=1;
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,file TEXT,generation INTEGER,compressed INTEGER,cwd TEXT,parent TEXT,header TEXT,
      offset INTEGER NOT NULL DEFAULT 0,last_seq INTEGER NOT NULL DEFAULT -1,owned INTEGER NOT NULL DEFAULT 1,device TEXT,inode TEXT,mtime REAL,size INTEGER);
    CREATE TABLE IF NOT EXISTS events(session_id TEXT,seq INTEGER,time INTEGER,type TEXT,role TEXT,text TEXT,parts TEXT,name TEXT,call_id TEXT,
      position INTEGER,length INTEGER,line_start INTEGER,line_length INTEGER,PRIMARY KEY(session_id,seq));
    CREATE INDEX IF NOT EXISTS event_time ON events(time);
    CREATE TABLE IF NOT EXISTS scopes(id TEXT PRIMARY KEY,selector TEXT NOT NULL,origin INTEGER NOT NULL,last_time INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS excluded(scope TEXT,session_id TEXT,PRIMARY KEY(scope,session_id));
    CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,scope TEXT,since INTEGER,until INTEGER,revision INTEGER,status TEXT,dir TEXT,worker TEXT,created INTEGER,manifest TEXT,report TEXT,decision TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS active_run ON runs(scope) WHERE scope IS NOT NULL AND status='pending';
    CREATE TABLE IF NOT EXISTS run_events(run_id TEXT,session_id TEXT,seq INTEGER,PRIMARY KEY(run_id,session_id,seq));
    CREATE INDEX IF NOT EXISTS consumed_event ON run_events(session_id,seq);`);
  return db;
}

function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = operation(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

function discover(root) {
  const entries = [], errors = [];
  function visit(directory) {
    try {
      const files = fs.readdirSync(directory, { withFileTypes: true });
      const logs = files.filter(file => file.isFile() && CANONICAL.test(file.name)).map(file => {
        const match = CANONICAL.exec(file.name);
        return { file: path.join(directory, file.name), generation: Number(match[1] || 0), compressed: Boolean(match[2]) };
      }).sort((a, b) => b.generation - a.generation);
      if (logs.length) entries.push({ ...logs[0], ambiguous: logs[1]?.generation === logs[0].generation });
      for (const item of files) if (item.isDirectory()) visit(path.join(directory, item.name));
    } catch (error) { errors.push({ file: directory, error: error.message }); }
  }
  visit(root);
  return { entries, errors };
}

function bytesAt(fd, start, length) {
  const buffer = Buffer.alloc(length);
  let count = 0;
  while (count < length) {
    const read = fs.readSync(fd, buffer, count, length - count, start + count);
    if (!read) throw new Error('source shortened while reading');
    count += read;
  }
  return buffer;
}

// Walk frame headers/block sizes without decompressing historical frames.
function frameEnd(fd, start, limit) {
  let at = start;
  const take = count => {
    if (at + count > limit) return null;
    const data = bytesAt(fd, at, count); at += count; return data;
  };
  const magic = take(4);
  if (!magic) return null;
  if (magic.readUInt32LE() !== 0xFD2FB528) throw new Error(`invalid Zstandard frame at ${start}`);
  const flag = take(1);
  if (!flag) return null;
  const descriptor = flag[0];
  if (descriptor & 0x18) throw new Error('invalid Zstandard header');
  const sizeFlag = descriptor >>> 6, single = Boolean(descriptor & 0x20), dictionary = descriptor & 3;
  const count = (single ? 0 : 1) + (dictionary === 3 ? 4 : dictionary) + (sizeFlag ? 1 << sizeFlag : single ? 1 : 0);
  if (at + count > limit) return null;
  at += count;
  for (;;) {
    const block = take(3);
    if (!block) return null;
    const value = block.readUIntLE(0, 3), type = (value >>> 1) & 3;
    if (type === 3) throw new Error('invalid Zstandard block');
    const length = type === 1 ? 1 : value >>> 3;
    if (at + length > limit) return null;
    at += length;
    if (value & 1) break;
  }
  if (descriptor & 4) at += 4;
  return at <= limit ? at : null;
}

function* physicalRows(entry, start, stats, snapshotSize) {
  const fd = fs.openSync(entry.file, 'r');
  try {
    const limit = snapshotSize ?? fs.fstatSync(fd).size;
    if (entry.compressed) {
      let at = start;
      while (at < limit) {
        const end = frameEnd(fd, at, limit);
        if (end === null) throw new Error('incomplete final Zstandard frame; retry after append');
        const encoded = bytesAt(fd, at, end - at);
        const plain = zlib.zstdDecompressSync(encoded);
        stats.bytesRead += encoded.length; stats.framesRead++;
        let lineStart = 0;
        while (lineStart < plain.length) {
          const lineEnd = plain.indexOf(10, lineStart);
          if (lineEnd < 0) throw new Error('incomplete JSONL line inside frame');
          if (lineEnd > lineStart) yield { row: JSON.parse(plain.subarray(lineStart, lineEnd).toString('utf8')),
            position: at, length: end - at, lineStart, lineLength: lineEnd - lineStart, nextOffset: end };
          lineStart = lineEnd + 1;
        }
        at = end;
      }
    } else {
      let at = start, pending = Buffer.alloc(0), linePosition = start;
      while (at < limit) {
        const chunk = bytesAt(fd, at, Math.min(1024 * 1024, limit - at));
        stats.bytesRead += chunk.length; at += chunk.length;
        const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        let lineStart = 0, lineEnd;
        while ((lineEnd = data.indexOf(10, lineStart)) >= 0) {
          const length = lineEnd - lineStart;
          if (length) yield { row: JSON.parse(data.subarray(lineStart, lineEnd).toString('utf8')),
            position: linePosition, length, lineStart: 0, lineLength: length, nextOffset: linePosition + length + 1 };
          linePosition += length + 1; lineStart = lineEnd + 1;
        }
        pending = data.subarray(lineStart);
      }
      if (pending.length) throw new Error('incomplete final JSONL line; retry after append');
    }
  } finally { fs.closeSync(fd); }
}

function headerOf(entry) {
  const iterator = physicalRows(entry, 0, { bytesRead: 0, framesRead: 0 });
  try {
    const item = iterator.next().value, header = item?.row;
    if (header?.type !== 'session' || typeof header.id !== 'string' || header.version !== entry.generation)
      throw new Error('invalid Session header');
    return { header, headerEnd: item.nextOffset };
  } finally { iterator.return(); }
}

function catalog(db, root) {
  const { entries, errors } = discover(root);
  const selected = [];
  const byFile = db.prepare('SELECT * FROM sessions WHERE file=?');
  const put = db.prepare(`INSERT INTO sessions(id,file,generation,compressed,cwd,parent,header,owned,device,inode)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET file=excluded.file,cwd=excluded.cwd,parent=excluded.parent,header=excluded.header`);
  for (const entry of entries) {
    try {
      if (entry.ambiguous) throw new Error('multiple artifacts have the same generation');
      const prior = byFile.get(entry.file);
      const stat = fs.statSync(entry.file);
      let header;
      if (prior && String(stat.dev) === prior.device && String(stat.ino) === prior.inode) header = JSON.parse(prior.header);
      else {
        header = headerOf(entry).header;
        const existing = db.prepare('SELECT * FROM sessions WHERE id=?').get(header.id);
        if (existing && (existing.file !== entry.file || existing.device !== String(stat.dev) || existing.inode !== String(stat.ino)))
          throw new Error(`Session artifact replaced: ${header.id}`);
        put.run(header.id, entry.file, entry.generation, Number(entry.compressed), header.cwd || null, header.parentSession || null,
          JSON.stringify(header), Number(!header.isSeeded), String(stat.dev), String(stat.ino));
      }
      selected.push({ ...entry, header });
    } catch (error) { errors.push({ file: entry.file, error: error.message }); }
  }
  return { entries: selected, errors };
}

function syncSession(db, entry, stats, cleanText) {
  const insert = db.prepare(`INSERT INTO events(session_id,seq,time,type,role,text,parts,name,call_id,position,length,line_start,line_length)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  transaction(db, () => {
    const stored = db.prepare('SELECT * FROM sessions WHERE id=?').get(entry.header.id);
    const stat = fs.statSync(entry.file);
    if (String(stat.dev) !== stored.device || String(stat.ino) !== stored.inode) throw new Error('Session artifact replaced');
    if (stat.size < stored.offset) throw new Error('Session source shortened; rebuild the index separately');
    if (stat.size === stored.size && stat.mtimeMs === stored.mtime) { stats.sessionsSkipped++; return; }
    if (stat.size === stored.offset && stored.size !== null && stat.mtimeMs !== stored.mtime) throw new Error('Session source changed without append');
    let offset = stored.offset, lastSeq = stored.last_seq, owned = Boolean(stored.owned), added = 0;
    for (const item of physicalRows(entry, offset, stats, stat.size)) {
      const row = item.row;
      if (row.type === 'session' && offset === 0) {
        if (row.id !== entry.header.id || row.version !== 4) throw new Error('unsupported or changed Session header');
        offset = item.nextOffset; continue;
      }
      if (row.seq !== lastSeq + 1 || !Number.isSafeInteger(row.time)) throw new Error(`invalid event sequence/time at ${row.seq}`);
      lastSeq = row.seq; offset = item.nextOffset;
      if (row.type === 'session/end-seed') {
        owned = true;
        continue;
      }
      if (!owned) continue;
      const role = row.type === 'user/message' ? 'user' : row.type === 'assistant/message' ? 'assistant' : null;
      const message = row.type === 'user/message' ? row.data : row.data?.message;
      const content = typeof message?.content === 'string' ? [{ type: 'text', text: message.content }] : Array.isArray(message?.content) ? message.content : [];
      const text = role ? cleanText(content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n'), role) : null;
      const parts = content.flatMap((block, i) => block?.type === 'text' ? [] : [{ i, type: block?.type || 'unknown', ...(block?.name ? { name: block.name } : {}) }]);
      insert.run(entry.header.id, row.seq, row.time, row.type, role, text?.text || null,
        JSON.stringify({ parts, removed: text?.removed || [] }), row.data?.name || null,
        row.data?.callId || row.data?.subCallId || row.data?.message?.toolCallId || null,
        item.position, item.length, item.lineStart, item.lineLength);
      added++;
    }
    if (!owned) throw new Error('seeded Session has no end-seed marker');
    db.prepare('UPDATE sessions SET offset=?,last_seq=?,owned=?,mtime=?,size=? WHERE id=?')
      .run(stat.size, lastSeq, Number(owned), stat.mtimeMs, stat.size, entry.header.id);
    stats.eventsAdded += added;
  });
}

function exclusionClosure(db, scope, roots) {
  const excluded = new Set(db.prepare('SELECT session_id FROM excluded WHERE scope=?').all(scope).map(row => row.session_id));
  for (const id of roots) if (id) excluded.add(id);
  const parents = db.prepare('SELECT id,parent FROM sessions').all();
  let changed;
  do {
    changed = false;
    for (const row of parents) if (row.parent && excluded.has(row.parent) && !excluded.has(row.id)) { excluded.add(row.id); changed = true; }
  } while (changed);
  transaction(db, () => {
    const put = db.prepare('INSERT OR IGNORE INTO excluded(scope,session_id) VALUES(?,?)');
    for (const id of excluded) put.run(scope, id);
  });
  return excluded;
}

function detail(db, ref, stats = { bytesRead: 0, framesRead: 0 }) {
  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(ref);
  if (!match) throw new Error(`Invalid reference: ${ref}`);
  const event = db.prepare('SELECT * FROM events WHERE session_id=? AND seq=?').get(match[1], Number(match[2]));
  if (!event) throw new Error(`Not indexed: ${ref}`);
  const session = db.prepare('SELECT * FROM sessions WHERE id=?').get(match[1]);
  const stat = fs.statSync(session.file);
  if (String(stat.dev) !== session.device || String(stat.ino) !== session.inode || stat.size < event.position + event.length)
    throw new Error('indexed source replaced or shortened');
  const fd = fs.openSync(session.file, 'r');
  let plain;
  try {
    const buffer = bytesAt(fd, event.position, event.length);
    stats.bytesRead += buffer.length;
    plain = session.compressed ? zlib.zstdDecompressSync(buffer) : buffer;
    if (session.compressed) stats.framesRead++;
  } finally { fs.closeSync(fd); }
  const row = JSON.parse(plain.subarray(event.line_start, event.line_start + event.line_length).toString('utf8'));
  if (row.seq !== event.seq) throw new Error('indexed event no longer matches source');
  const message = row.type === 'user/message' ? row.data : row.data?.message;
  const content = match[3] === undefined ? row.data : message?.content?.[Number(match[3])];
  if (content === undefined) throw new Error(`Missing content: ${ref}`);
  return { ref, sessionId: match[1], seq: row.seq, time: row.time, type: row.type, content };
}

module.exports = { openIndex, transaction, catalog, syncSession, exclusionClosure, detail };
