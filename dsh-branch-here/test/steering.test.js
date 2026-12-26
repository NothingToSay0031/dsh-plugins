import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');

test('steering renderer is registered without DOM patching', () => {
  assert.match(source, /name: nodes, key: 'steering', priority: -\d+/);
  assert.doesNotMatch(source, /renderSlotChain\('conversation.chat.user.before'|require\('@deepseek-ai\//);
  assert.match(source, /ctx\.slots\.inject\(nodes/);
  assert.match(source, /renderFactorySlot\('conversation\.chat\.user\.content'/);
  assert.match(source, /requestRewind: id => requestRewind\(sessionId, id\)/);
  assert.doesNotMatch(source, /document\.querySelector|MutationObserver|appendChild/);
});

test('steering renderer keeps copy and retract actions in its own action row', () => {
  assert.match(source, /navigator\.clipboard\.writeText\(text\)/);
  assert.match(source, /branch-here-steering-action/);
  assert.match(source, /h\(RetractButton, \{/);
  assert.match(source, /messageId, useSessions, useAccess, useTheme, requestRewind, t/);
});
