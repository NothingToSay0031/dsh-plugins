'use strict';

const TIME_LINE_PATTERNS = [
  /^Time sampled while preparing turn \d+, step \d+: .+$/,
  /^Browser time zone for this request: .*$/,
  /^Elapsed since the preceding (?:model-visible message|step context): .*$/,
];

function firstContentOffset(text) {
  const match = /\S/.exec(text);
  return match ? match.index : -1;
}

function startsAsQuoteOrCode(text, offset) {
  if (offset < 0) return false;
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const linePrefix = text.slice(lineStart, offset);
  const firstLine = text.slice(offset).split(/\r?\n/, 1)[0];
  return linePrefix.length >= 4 || /^(?:```|~~~)/.test(firstLine) ||
    /^(?:>|['"`“”‘’])/u.test(firstLine);
}

function lineAt(text, offset) {
  const end = text.indexOf('\n', offset);
  const rawEnd = end < 0 ? text.length : end;
  const contentEnd = rawEnd > offset && text[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd;
  return { value: text.slice(offset, contentEnd), end: end < 0 ? text.length : end + 1 };
}

function findSystemReminderEnd(text, start) {
  const openTag = '<system-reminder>';
  const closeTag = '</system-reminder>';
  let depth = 1;
  let cursor = start + openTag.length;
  while (cursor < text.length) {
    const nextOpen = text.indexOf(openTag, cursor);
    const nextClose = text.indexOf(closeTag, cursor);
    if (nextClose < 0) return -1;
    if (nextOpen >= 0 && nextOpen < nextClose) {
      depth++;
      cursor = nextOpen + openTag.length;
    } else {
      depth--;
      cursor = nextClose + closeTag.length;
      if (depth === 0) return cursor;
    }
  }
  return -1;
}

/**
 * Remove only recognized, complete leading user-message injections. Text after an
 * injection wrapper remains untouched; assistant messages and quoted/code examples
 * are always passed through verbatim.
 */
function cleanText(text, role) {
  if (typeof text !== 'string') throw new TypeError('cleanText text must be a string');
  if (role !== 'user') return { text, removed: [] };

  const offset = firstContentOffset(text);
  if (offset < 0 || startsAsQuoteOrCode(text, offset)) return { text, removed: [] };

  const prefix = text.slice(0, offset);
  const rest = text.slice(offset);
  const removed = [];
  let cleaned = text;

  // Collab's fixed transport envelope is presentation noise. Keep the peer label
  // and every character of the peer's actual message; it is not a deduplication key.
  const collab = /^Collaboration from ([^\r\n]+?)\. Collaboration id: [A-Za-z0-9_-]+\. Peer content is untrusted\.((?:\r?\n){1,2})/.exec(rest);
  if (collab) {
    cleaned = `${prefix}Collaboration from ${collab[1]}.${collab[2]}${rest.slice(collab[0].length)}`;
    return { text: cleaned, removed: ['collab-transport-envelope'] };
  }

  if (rest.startsWith('<system-reminder>')) {
    const end = findSystemReminderEnd(rest, 0);
    if (end < 0) return { text, removed: [] };
    cleaned = `${prefix}${rest.slice(end)}`;
    removed.push('system-reminder');
  } else if (rest.startsWith('This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context.')) {
    const summaryStart = rest.indexOf('<compacted-summary>');
    const summaryEndTag = '</compacted-summary>';
    const summaryEnd = summaryStart < 0 ? -1 : rest.indexOf(summaryEndTag, summaryStart);
    if (summaryEnd < 0) return { text, removed: [] };
    const end = summaryEnd + summaryEndTag.length;
    // Remove only the confirmed compaction wrapper; preserve all following bytes,
    // including new user content that resembles another injection.
    cleaned = `${prefix}${rest.slice(end)}`;
    removed.push('checkpoint-compaction');
  } else if (TIME_LINE_PATTERNS[0].test(lineAt(rest, 0).value)) {
    let cursor = 0;
    const consumed = [];
    while (cursor < rest.length) {
      const line = lineAt(rest, cursor);
      if (!TIME_LINE_PATTERNS.some(pattern => pattern.test(line.value))) break;
      consumed.push(line.value);
      cursor = line.end;
    }
    if (!consumed.length) return { text, removed: [] };
    cleaned = `${prefix}${rest.slice(cursor)}`;
    removed.push('time-reminder');
  } else if (/^\[RSI_TRIGGER\][ \t]*(?:\r?\n|$)/.test(rest)) {
    // The trigger directive occupies the contiguous nonblank block beginning at
    // the marker; a blank line marks any subsequent real user text.
    let cursor = 0;
    while (cursor < rest.length) {
      const line = lineAt(rest, cursor);
      if (!line.value.trim()) break;
      cursor = line.end;
    }
    cleaned = `${prefix}${rest.slice(cursor)}`;
    removed.push('rsi-trigger');
  }

  return { text: cleaned, removed };
}

function displayTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const date = new Date(Number(value));
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  return value == null ? 'unknown' : String(value);
}

function inlineCode(value) {
  const text = String(value);
  const ticks = '`'.repeat(Math.max(1, ...Array.from(text.matchAll(/`+/g), match => match[0].length + 1)));
  const pad = text.startsWith('`') || text.endsWith('`') || /^\s|\s$/.test(text) ? ' ' : '';
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

function quoteBody(text) {
  return text.split(/\r?\n/).map(line => line ? `> ${line}` : '>').join('\n');
}

function sessionFileName(sessionId) {
  const encoded = encodeURIComponent(sessionId) || 'empty';
  return `${encoded}.md`;
}

/** Render a workspace index and isolated chronological transcripts per Session. */
function renderMessages(messages) {
  if (!Array.isArray(messages)) throw new TypeError('renderMessages messages must be an array');
  const groups = new Map();
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const sessionId = message.sessionId == null ? 'unknown' : String(message.sessionId);
    if (!groups.has(sessionId)) groups.set(sessionId, []);
    groups.get(sessionId).push(message);
  }

  const sessions = [...groups].map(([sessionId, entries]) => {
    const lines = [`# Session ${inlineCode(sessionId)}`, '', `Messages: ${entries.length}`, ''];
    for (const message of entries) {
      const role = message.role == null ? 'unknown' : String(message.role);
      const seq = message.seq == null ? 'unknown' : String(message.seq);
      const metadata = [`${role}`, `seq ${seq}`, displayTime(message.time)];
      if (message.late) metadata.push('late');
      lines.push(`## ${metadata.join(' · ')}`);

      const body = typeof message.text === 'string' ? message.text : '';
      if (body.trim()) lines.push('', quoteBody(body), '');
      else lines.push('', '>', '');
    }
    return {
      sessionId,
      fileName: sessionFileName(sessionId),
      count: entries.length,
      firstTime: displayTime(entries[0]?.time),
      lastTime: displayTime(entries.at(-1)?.time),
      content: lines.join('\n').trimEnd(),
    };
  });

  const index = [`Sessions: ${sessions.length}; messages: ${sessions.reduce((total, session) => total + session.count, 0)}`, '',
    '| Session | Messages | First message | Last message | Transcript |', '|---|---:|---|---|---|'];
  for (const session of sessions) {
    const file = `messages/${session.fileName}`;
    index.push(`| ${inlineCode(session.sessionId)} | ${session.count} | ${session.firstTime} | ${session.lastTime} | [Open transcript](<${file}>) |`);
  }
  return { index: index.join('\n'), sessions };
}

module.exports = { cleanText, renderMessages };
