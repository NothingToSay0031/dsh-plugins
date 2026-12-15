// Preset patch documents: Loader YAML dialect, minimal text edits, upstream
// derivation, and protection of every field outside the managed settings.

import { createRequire } from 'node:module';
import { ENTRY_LIST_SCHEMA, dumpEntryList } from '../preset-baseline.js';
import { routePresetPlugins } from '../preset-routing.js';
import { fail, isRecord, canonical } from './domain.js';
const require = createRequire(import.meta.url);
const yaml = require('../vendor/js-yaml.cjs');

// The profile patch is read the way the Host reads it: the Loader's own
// entry-list dialect, so a `!!js` condition compares equal on both sides of
// a rewrite and a written declaration reads back exactly as it was declared.
export const SCHEMA = ENTRY_LIST_SCHEMA;

// The profile row of this plugin. It carries the customisations the profile
// owner keeps on top of the upstream declaration of a preset.
export const PLUGIN_ROW_ID = 'agent-control-center';

function normalizeText(text) {
  return String(text).replace(/\r\n/g, '\n');
}

export function parseDocuments(text, options = {}) {
  if (normalizeText(text).trim() === '') {
    if (options.allowEmpty) return [];
    fail('cordis.patch.yml 的顶层必须是至少包含一个条目的 YAML 数组', {
      code: 'agent-control-center/patch-shape',
    });
  }
  let docs;
  try {
    docs = yaml.load(normalizeText(text), { schema: SCHEMA });
  } catch (error) {
    fail(`cordis.patch.yml 解析失败：${error instanceof Error ? error.message : String(error)}`, {
      code: 'agent-control-center/patch-parse',
    });
  }
  if (!Array.isArray(docs) || docs.length === 0) {
    if (options.allowEmpty) return [];
    fail('cordis.patch.yml 的顶层必须是至少包含一个条目的 YAML 数组', {
      code: 'agent-control-center/patch-shape',
    });
  }
  return docs;
}

export function findBlockRange(text) {
  const lines = String(text).split('\n');
  const stripped = lines.map(line => line.replace(/\r$/, ''));
  const itemIdx = stripped.findIndex(line => line.trim() === '- id: compaction-basic');
  if (itemIdx < 0) fail('cordis.patch.yml 中找不到 compaction-basic 行');
  const itemIndent = /^\s*/.exec(stripped[itemIdx])[0].length;
  let itemEnd = itemIdx + 1;
  while (itemEnd < stripped.length) {
    if (stripped[itemEnd].trim() === '') {
      itemEnd += 1;
      continue;
    }
    if (/^\s*/.exec(stripped[itemEnd])[0].length <= itemIndent) break;
    itemEnd += 1;
  }
  const cfgIdx = stripped.findIndex((line, index) => index > itemIdx && index < itemEnd && /^\s*config:\s*$/.test(line));
  if (cfgIdx < 0) {
    // Base presets declare compaction-basic without a config block. Append the
    // generated block after the row's own keys, so a sibling key such as
    // `name:` keeps its place and its order.
    let insertAt = itemEnd;
    while (insertAt > itemIdx + 1 && stripped[insertAt - 1].trim() === '') insertAt -= 1;
    return { lines, cfgIdx: insertAt, cfgIndent: itemIndent + 2, end: insertAt };
  }
  const cfgIndent = /^\s*/.exec(stripped[cfgIdx])[0].length;
  let end = cfgIdx + 1;
  while (end < stripped.length) {
    const line = stripped[end];
    if (line.trim() === '') {
      end += 1;
      continue;
    }
    const indent = /^\s*/.exec(line)[0].length;
    // The block ends at the next sibling key of `config:`, not at the next
    // plugin row. A row may carry keys after its config block - the Host
    // renders a preset's child list as entry-list YAML, and a written config
    // block pushes the row's own `name:` behind it - and a block that ran to
    // the next row would swallow that sibling key and drop it from the file.
    // A sequence may sit at the key's own indent and still be its value.
    const isSequenceItem = /^\s*-\s/.test(line);
    if (indent < cfgIndent) break;
    if (indent === cfgIndent && !isSequenceItem) break;
    end += 1;
  }
  while (end > cfgIdx + 1 && stripped[end - 1].trim() === '') end -= 1;
  return { lines, cfgIdx, cfgIndent, end };
}

function indent(text, spaces) {
  const pad = ' '.repeat(spaces);
  return String(text)
    .split('\n')
    .map(line => `${pad}${line}`)
    .join('\n');
}

export function findPresetRowRange(text, presetId) {
  const lines = String(text).split('\n');
  const stripped = lines.map(line => line.replace(/\r$/, ''));
  const start = stripped.findIndex(line => line.trim() === `- id: preset-${presetId}`);
  if (start < 0) return null;
  let end = start + 1;
  while (end < stripped.length) {
    if (/^- \s*/.test(stripped[end])) break;
    end += 1;
  }
  return { start, end };
}

export function profilePresetIds(text) {
  const ids = [];
  for (const line of String(text).split('\n')) {
    const match = /^- id: preset-([^\s#]+)\s*(?:#.*)?$/.exec(line.replace(/\r$/, ''));
    if (match && !ids.includes(match[1])) ids.push(match[1]);
  }
  return ids;
}

function findToolPrunerRange(text, from = 0, to = Infinity) {
  const lines = String(text).split('\n');
  const stripped = lines.map(line => line.replace(/\r$/, ''));
  const itemIdx = stripped.findIndex((line, index) => index >= from && index < to
    && line.trim() === '- id: tool-result-pruner');
  if (itemIdx < 0) return null;
  const itemIndent = /^\s*/.exec(stripped[itemIdx])[0].length;
  let end = itemIdx + 1;
  while (end < stripped.length) {
    if (stripped[end].trim() === '') {
      end += 1;
      continue;
    }
    if (/^\s*/.exec(stripped[end])[0].length <= itemIndent) break;
    end += 1;
  }
  return { lines, itemIdx, itemIndent, end };
}

export function disableToolPruner(text, from = 0, to = Infinity) {
  const range = findToolPrunerRange(text, from, to);
  if (!range) return text;
  const lines = range.lines;
  const pad = ' '.repeat(range.itemIndent + 2);
  let disabledAt = -1;
  for (let index = range.itemIdx + 1; index < range.end; index += 1) {
    if (/^\s*disabled:\s*/.test(lines[index])) {
      disabledAt = index;
      break;
    }
  }
  if (disabledAt >= 0) {
    const suffix = lines[disabledAt].endsWith('\r') ? '\r' : '';
    lines[disabledAt] = `${pad}disabled: true${suffix}`;
  } else {
    const suffix = lines[range.itemIdx].endsWith('\r') ? '\r' : '';
    lines.splice(range.itemIdx + 1, 0, `${pad}disabled: true${suffix}`);
  }
  return lines.join('\n');
}

function indentOf(line) {
  return /^\s*/.exec(line)[0].length;
}

// One `- id: <itemId>` row inside a list, from its line to the next row at the
// same or a shallower indent.
export function findListItemRange(lines, itemId) {
  const itemIdx = lines.findIndex(line => line.replace(/\r$/, '').trim() === `- id: ${itemId}`);
  if (itemIdx < 0) return null;
  const itemIndent = indentOf(lines[itemIdx]);
  let end = itemIdx + 1;
  while (end < lines.length) {
    if (lines[end].trim() === '') {
      end += 1;
      continue;
    }
    if (indentOf(lines[end]) <= itemIndent) break;
    end += 1;
  }
  while (end > itemIdx + 1 && lines[end - 1].trim() === '') end -= 1;
  return { itemIdx, itemIndent, end };
}

// The block introduced by `key:` at exactly `keyIndent`, up to the next key at
// the same or a shallower indent.
export function findKeyBlockRange(lines, from, to, key, keyIndent) {
  for (let start = from; start < to; start += 1) {
    const line = lines[start].replace(/\r$/, '');
    if (indentOf(line) !== keyIndent) continue;
    if (!new RegExp(`^\\s*${key}:`).test(line)) continue;
    let end = start + 1;
    while (end < to) {
      if (lines[end].trim() === '') {
        end += 1;
        continue;
      }
      if (indentOf(lines[end]) <= keyIndent) break;
      end += 1;
    }
    while (end > start + 1 && lines[end - 1].trim() === '') end -= 1;
    return { start, end };
  }
  return null;
}

export function modifyPresetContent(content, config, newline, options = {}) {
  const range = findBlockRange(content);
  const withConfig = replaceBlock(
    content,
    range,
    generateBlock(config, range, newline),
  );
  const withName = typeof options.compactionBasicName === 'string' && options.compactionBasicName
    ? ensureCompactionBasicNames(withConfig, options.compactionBasicName)
    : withConfig;
  return disableToolPruner(withName);
}

// A declaration whose plugin row lost its `name:` cannot be mounted by the
// Host - the preset then reads as "row N names no plugin" and the client
// shows that diagnostic instead of the preset. The canonical name is taken
// from the preset that still carries it and written back onto the row.
export function ensureCompactionBasicNames(text, name) {
  const lines = String(text).split('\n');
  const stripped = lines.map(line => line.replace(/\r$/, ''));
  const itemIdxs = stripped
    .map((line, index) => (line.trim() === '- id: compaction-basic' ? index : -1))
    .filter(index => index >= 0);
  // Insert from the last row backwards, so the earlier indices stay valid.
  for (const itemIdx of itemIdxs.reverse()) {
    const itemIndent = /^\s*/.exec(stripped[itemIdx])[0].length;
    let itemEnd = itemIdx + 1;
    while (itemEnd < stripped.length) {
      if (stripped[itemEnd].trim() === '') {
        itemEnd += 1;
        continue;
      }
      if (/^\s*/.exec(stripped[itemEnd])[0].length <= itemIndent) break;
      itemEnd += 1;
    }
    const hasName = stripped.slice(itemIdx + 1, itemEnd).some(line => /^\s*name:\s*/.test(line));
    if (hasName) continue;
    const suffix = lines[itemIdx].endsWith('\r') ? '\r' : '';
    lines.splice(itemIdx + 1, 0, `${' '.repeat(itemIndent + 2)}name: ${JSON.stringify(name)}${suffix}`);
  }
  return lines.join('\n');
}

export function parseEntryList(text, label) {
  let docs;
  try {
    docs = yaml.load(normalizeText(text), { schema: SCHEMA });
  } catch (error) {
    fail(`${label} 解析失败：${error instanceof Error ? error.message : String(error)}`, {
      code: 'agent-control-center/preset-parse',
    });
  }
  if (!Array.isArray(docs)) {
    fail(`${label} 必须是插件行数组`, { code: 'agent-control-center/preset-parse' });
  }
  return docs;
}

// The two things this plugin owns inside a child list: the config of the
// compaction-basic row and the enablement of the tool-result-pruner row.
// A preset row keeps its child list under `config.plugins`, so the walk
// follows that list too and the same comparison works on a whole row and on
// a bare child list.
export function stripManagedFields(rows) {
  const clone = routePresetPlugins(rows);
  const visit = list => {
    if (!Array.isArray(list)) return;
    for (const row of list) {
      if (!isRecord(row)) continue;
      if (row.id === 'compaction-basic') {
        delete row.config;
        continue;
      }
      if (row.id === 'tool-result-pruner') {
        delete row.disabled;
        continue;
      }
      if (row.group === true) {
        visit(row.config);
        continue;
      }
      if (isRecord(row.config) && Array.isArray(row.config.plugins)) visit(row.config.plugins);
    }
  };
  visit(clone);
  return clone;
}

function findRow(rows, id) {
  if (!Array.isArray(rows)) return undefined;
  for (const row of rows) {
    if (!isRecord(row)) continue;
    if (row.id === id) return row;
    if (row.group === true) {
      const nested = findRow(row.config, id);
      if (nested) return nested;
    }
    if (isRecord(row.config) && Array.isArray(row.config.plugins)) {
      const nested = findRow(row.config.plugins, id);
      if (nested) return nested;
    }
  }
  return undefined;
}

// The baseline of a preset row.
//
// A preset row in the profile replaces the whole `config` of the preset it
// names, so a profile that carries one has to restate the whole child list.
// The baseline of that restatement is the bundle declaration behind the row,
// never the effective declaration: the effective one already carries the
// profile's own row, so reading it back freezes the copy and an upstream
// rename is never absorbed.
//
// The customisations the profile owner wants to keep are declared in this
// plugin's own profile row, so a preset row stays a pure derivative of the
// upstream declaration plus the declared customisations plus the two fields
// this plugin manages.
// The declared customisations of one preset, read from this plugin's row.
export function presetOverrides(docs, presetId) {
  const row = (docs || []).find(entry => entry && entry.id === PLUGIN_ROW_ID);
  const all = row?.config?.presetOverrides;
  if (all === undefined) return [];
  if (!isRecord(all)) {
    fail(`${PLUGIN_ROW_ID} 的 config.presetOverrides 必须是对象`, {
      code: 'agent-control-center/preset-overrides',
    });
  }
  const list = all[presetId];
  if (list === undefined) return [];
  if (!Array.isArray(list)) {
    fail(`${PLUGIN_ROW_ID} 的 config.presetOverrides.${presetId} 必须是数组`, {
      code: 'agent-control-center/preset-overrides',
      preset: presetId,
    });
  }
  return list;
}

// Apply the declared customisations to an upstream child list.
export function applyPresetOverrides(plugins, overrides, presetId) {
  const rows = structuredClone(plugins);
  for (const [index, override] of overrides.entries()) {
    if (!isRecord(override)) {
      fail(`预设 ${presetId} 的覆盖项 ${index} 不是对象`, {
        code: 'agent-control-center/preset-overrides',
        preset: presetId,
        index,
      });
    }
    const id = typeof override.id === 'string' ? override.id.trim() : '';
    if (!id) {
      fail(`预设 ${presetId} 的覆盖项 ${index} 缺少 id`, {
        code: 'agent-control-center/preset-overrides',
        preset: presetId,
        index,
      });
    }
    const target = findRow(rows, id);
    if (!target) {
      rows.push({
        id,
        ...(override.name === undefined ? {} : { name: override.name }),
        ...(override.config === undefined ? {} : { config: structuredClone(override.config) }),
        ...(override.disabled === undefined ? {} : { disabled: override.disabled }),
      });
      continue;
    }
    if (override.name !== undefined) target.name = override.name;
    if (override.disabled !== undefined) target.disabled = override.disabled;
    if (override.config !== undefined) {
      if (!isRecord(override.config)) {
        fail(`预设 ${presetId} 的覆盖项 ${id} 的 config 必须是对象`, {
          code: 'agent-control-center/preset-overrides',
          preset: presetId,
          index,
        });
      }
      target.config = {
        ...(isRecord(target.config) ? target.config : {}),
        ...structuredClone(override.config),
      };
    }
  }
  return rows;
}

// The upstream declaration of a preset with the declared customisations
// applied. `null` when the Host does not expose a declaration.
export function presetBaseline(source, overrides) {
  const upstream = source?.upstream;
  if (!isRecord(upstream) || !Array.isArray(upstream.plugins)) return null;
  const name = upstream.name ?? source.name;
  const description = upstream.description ?? source.description;
  return {
    id: typeof upstream.id === 'string' ? upstream.id : source.id,
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
    ...(upstream.order === undefined ? {} : { order: upstream.order }),
    plugins: applyPresetOverrides(upstream.plugins, overrides, source.id),
  };
}

// The differences between the profile's own preset row and the declaration it
// should be derived from. A difference the profile holds and the upstream
// does not is a customisation a rewrite would drop, so it has to be declared
// in this plugin's row before the row may be rewritten. A difference the
// upstream holds and the profile does not is an outdated copy: the rewrite
// restores it and nothing is lost.
export function presetDrift(current, baseline) {
  current = routePresetPlugins(current);
  baseline = routePresetPlugins(baseline);
  const drift = [];
  const sameValue = (left, right) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
  const visit = (currentRows, baselineRows, prefix) => {
    const baselineById = new Map();
    for (const row of baselineRows || []) {
      if (isRecord(row)) baselineById.set(row.id, row);
    }
    for (const row of currentRows || []) {
      if (!isRecord(row)) continue;
      const label = prefix ? `${prefix}.${row.id}` : String(row.id);
      const other = baselineById.get(row.id);
      if (!other) {
        drift.push({ path: label, kind: 'extra-row' });
        continue;
      }
      for (const key of Object.keys(row)) {
        if (key === 'config') continue;
        if (row.id === 'tool-result-pruner' && key === 'disabled') continue;
        if (!(key in other)) {
          drift.push({ path: `${label}.${key}`, kind: 'extra' });
          continue;
        }
        if (!sameValue(row[key], other[key])) {
          drift.push({ path: `${label}.${key}`, kind: 'changed' });
        }
      }
      if (row.id === 'compaction-basic') continue;
      if (row.group === true) {
        if (Array.isArray(row.config) && Array.isArray(other.config)) {
          visit(row.config, other.config, label);
        } else if (!sameValue(row.config, other.config)) {
          drift.push({ path: `${label}.config`, kind: 'changed' });
        }
        continue;
      }
      const currentConfig = isRecord(row.config) ? row.config : {};
      const baselineConfig = isRecord(other.config) ? other.config : {};
      for (const key of Object.keys(currentConfig)) {
        if (!(key in baselineConfig)) {
          drift.push({ path: `${label}.config.${key}`, kind: 'extra' });
          continue;
        }
        if (!sameValue(currentConfig[key], baselineConfig[key])) {
          drift.push({ path: `${label}.config.${key}`, kind: 'changed' });
        }
      }
    }
  };
  visit(current, baseline, '');
  return drift;
}

// The profile's own row for a preset, as text.
export function currentPresetRow(text, presetId) {
  const range = findPresetRowRange(text, presetId);
  if (!range) return null;
  const lines = String(text).split('\n').slice(range.start, range.end);
  return { range, text: lines.join('\n') };
}

// The child list of the profile's own row for a preset.
export function currentPresetPlugins(text, presetId) {
  const row = currentPresetRow(text, presetId);
  if (!row) return null;
  const entry = parseDocuments(row.text)[0];
  if (!isRecord(entry?.config) || !Array.isArray(entry.config.plugins)) return null;
  return entry.config.plugins;
}

// The effective row for a preset across both layers: the home layer is applied
// last and wins over the profile layer, so a row in the home file shadows the
// same row in the profile file.
function effectivePresetRow(profileText, homeText, presetId) {
  return currentPresetRow(homeText, presetId) ?? currentPresetRow(profileText, presetId);
}

export function effectivePresetConfig(profileText, homeText, presetId) {
  const row = effectivePresetRow(profileText, homeText, presetId);
  if (!row) return null;
  const entry = parseDocuments(row.text)[0];
  return isRecord(entry?.config) ? entry.config : null;
}

export function effectivePresetPlugins(profileText, homeText, presetId) {
  const config = effectivePresetConfig(profileText, homeText, presetId);
  return isRecord(config) && Array.isArray(config.plugins) ? config.plugins : null;
}

// Whether two child lists agree outside the two fields this plugin manages.
export function sameExceptManagedFields(current, baseline) {
  return JSON.stringify(canonical(stripManagedFields(current)))
    === JSON.stringify(canonical(stripManagedFields(baseline)));
}

// A preset row also declares its own metadata (id, name, description, order).
// When upstream changes only that metadata, an in-place edit of the child list
// would keep the stale copy and fail the post-write declaration check; the row
// has to be rebuilt just like one whose child list drifted.
export function samePresetMeta(currentConfig, baseline) {
  const meta = value => {
    const copy = isRecord(value) ? structuredClone(value) : {};
    delete copy.plugins;
    return JSON.stringify(canonical(copy));
  };
  return meta(currentConfig) === meta(baseline);
}

// Replace the profile's own row for a preset, keeping its place in the file.
export function replacePresetRow(text, presetId, rowText) {
  const range = findPresetRowRange(text, presetId);
  if (!range) return null;
  const lines = String(text).split('\n');
  return [
    ...lines.slice(0, range.start),
    ...String(rowText).split('\n'),
    ...lines.slice(range.end),
  ].join('\n');
}

// A rewritten child list must differ from the source declaration in the two
// managed fields only. A text edit that drops, moves or renames any other
// field would write a preset the Host refuses to mount, so the rewrite is
// compared against its source before anything is written.
export function assertOnlyManagedFieldsChanged(sourceText, modifiedText, presetId) {
  const label = `预设 ${presetId} 的插件行`;
  const before = stripManagedFields(parseEntryList(sourceText, label));
  const after = stripManagedFields(parseEntryList(modifiedText, label));
  const beforeRow = findRow(before, 'compaction-basic');
  const afterRow = findRow(after, 'compaction-basic');
  // The plugin restores the row's plugin name when the source lost it, so the
  // name is compared instead of ignored.
  if (beforeRow && afterRow && beforeRow.name === undefined && afterRow.name !== undefined) {
    beforeRow.name = afterRow.name;
  }
  if (JSON.stringify(canonical(before)) !== JSON.stringify(canonical(after))) {
    fail(`预设 ${presetId} 的覆盖改动了 compaction-basic 与 tool-result-pruner 之外的插件字段，拒绝写入`, {
      code: 'agent-control-center/preset-fields-changed',
      preset: presetId,
    });
  }
}

// Build the profile's own row for a preset from the upstream declaration.
// The row carries no `name:` of its own: the name belongs to the bundle
// declaration, and a copy of it in the profile would shadow the bundle when
// the plugin behind the preset is renamed.
export function buildPresetRow(source, config, newline, options = {}) {
  const baseline = options.baseline;
  if (typeof baseline !== 'string' || !baseline.trim()) {
    fail(`缺少预设 ${source?.id || ''} 的上游声明，无法生成覆盖`, {
      code: 'agent-control-center/preset-source',
    });
  }
  const plugins = modifyPresetContent(baseline, config, newline, options);
  assertOnlyManagedFieldsChanged(baseline, plugins, source.id);
  const meta = isRecord(options.meta) ? options.meta : {};
  const lines = [
    `- id: preset-${source.id}`,
    '  config:',
    `    id: ${JSON.stringify(meta.id ?? source.id)}`,
  ];
  if (meta.name) lines.push(`    name: ${JSON.stringify(meta.name)}`);
  if (meta.description) lines.push(`    description: ${JSON.stringify(meta.description)}`);
  if (Number.isFinite(Number(meta.order))) lines.push(`    order: ${Number(meta.order)}`);
  lines.push('    plugins:');
  lines.push(indent(plugins, 6));
  return lines.join(newline);
}

export function appendPresetRow(text, row, newline) {
  const base = String(text).endsWith(newline) ? String(text) : `${text}${newline}`;
  return `${base}${row}${newline}`;
}

// Called only by an explicit SAVE. The shared routing module owns the entire
// migration; this adapter only writes its result back into the selected row.
export function migratePresetRow(text, presetId, newline) {
  const current = currentPresetRow(text, presetId);
  if (!current) return text;
  const rows = parseDocuments(current.text);
  rows[0].config.plugins = routePresetPlugins(rows[0].config.plugins);
  let migrated = dumpEntryList(rows).replace(/\n$/, '').replace(/\n/g, newline);
  // replacePresetRow joins with LF; carry CR at the boundary to the next row
  // (or the original trailing newline), just as the other minimal edits do.
  if (current.text.endsWith('\n')) migrated += newline;
  else if (newline === '\r\n' && current.range.end < String(text).split('\n').length) migrated += '\r';
  return replacePresetRow(text, presetId, migrated);
}

// A top-level patch row does not have to carry an `id`: the Loader dialect also
// accepts `- insert:` rows whose real ids live inside `insert`. Matching those
// rows by id compares every id-less row against the *first* id-less row, so a
// patch with two `insert:` rows reports an untouched file as changed. Id-less
// rows are therefore matched by their position among the other id-less rows,
// and rows that do carry an id keep being matched by that id.
export function rowId(row) {
  const id = typeof row?.id === 'string' ? row.id.trim() : '';
  return id;
}

export function indexRows(rows) {
  const index = new Map();
  let anonymous = 0;
  for (const row of rows) {
    const id = rowId(row);
    const key = id ? `id:${id}` : `anonymous:${anonymous}`;
    if (!id) anonymous += 1;
    const bucket = index.get(key);
    if (bucket) bucket.push(row);
    else index.set(key, [row]);
  }
  return index;
}

export function rowLabel(key) {
  return key.startsWith('id:') ? key.slice(3) : '(unknown)';
}

export function assertNonselectedRowsUnchanged(originalDocs, candidateDocs, selected, baselines) {
  const selectedIds = new Set(selected.map(id => `preset-${id}`));
  const isSelected = row => selectedIds.has(rowId(row));
  const originalIndex = indexRows(originalDocs.filter(row => !isSelected(row)));
  const candidateIndex = indexRows(candidateDocs.filter(row => !isSelected(row)));

  for (const [key, originals] of originalIndex) {
    const candidates = candidateIndex.get(key) || [];
    if (candidates.length !== originals.length) {
      fail(`patch 中非目标预设 ${rowLabel(key)} 消失了`, {
        code: 'agent-control-center/outside-structure-changed',
        key,
      });
    }
    for (const [index, original] of originals.entries()) {
      if (JSON.stringify(canonical(candidates[index])) !== JSON.stringify(canonical(original))) {
        fail(`patch 中非目标预设 ${rowLabel(key)} 发生了变化`, {
          code: 'agent-control-center/outside-structure-changed',
          key,
        });
      }
    }
  }
  for (const key of candidateIndex.keys()) {
    if (originalIndex.has(key)) continue;
    fail(`patch 中出现了新的非目标条目 ${rowLabel(key)}`, {
      code: 'agent-control-center/outside-structure-changed',
      key,
    });
  }

  // A selected preset is rewritten from the upstream declaration, so its
  // content outside the compaction group may change - but only into that
  // declaration plus the two managed fields. A preset without an upstream
  // declaration keeps its own content and only the compaction group changes.
  const selectedDocs = new Map(
    originalDocs.filter(row => isSelected(row)).map(row => [row.id, row]),
  );
  for (const [id, original] of selectedDocs) {
    const candidate = candidateDocs.find(item => item?.id === id);
    if (!candidate) fail(`preset ${id} 在写入后消失`);
    const baseline = baselines?.get(id.replace(/^preset-/, ''));
    // Without an upstream declaration the row keeps its own content. Ignore
    // the compaction group and compare delegation rows after the shared
    // migration, so only that migration may change their structure.
    const stripPlugins = list => routePresetPlugins(list)
      .filter(plugin => plugin?.id !== 'compaction')
      .map(plugin => {
        if (!isRecord(plugin)) return plugin;
        if (plugin.group === true && Array.isArray(plugin.config)) {
          plugin.config = stripPlugins(plugin.config);
          return plugin;
        }
        return plugin;
      });
    const strip = row => {
      const plugins = row?.config?.plugins;
      if (Array.isArray(plugins)) row.config.plugins = stripPlugins(plugins);
      return row;
    };
    if (baseline) {
      const meta = config => {
        const copy = structuredClone(config ?? {});
        delete copy.plugins;
        return canonical(copy);
      };
      const before = stripManagedFields(structuredClone(baseline.plugins));
      const after = stripManagedFields(structuredClone(candidate.config?.plugins ?? []));
      if (JSON.stringify(canonical(before)) !== JSON.stringify(canonical(after))
        || JSON.stringify(meta(baseline)) !== JSON.stringify(meta(candidate.config))) {
        fail(`preset ${id} 与上游声明不一致，拒绝写入`, {
          code: 'agent-control-center/outside-structure-changed',
        });
      }
      continue;
    }
    const before = structuredClone(original);
    const after = structuredClone(candidate);
    if (JSON.stringify(canonical(strip(before))) !== JSON.stringify(canonical(strip(after)))) {
      fail(`preset ${id} 的 compaction 之外内容发生了变化`, {
        code: 'agent-control-center/outside-structure-changed',
      });
    }
  }
}

export function publicSnapshot(snapshot, presetSources = [], profileText = '', homeText = '') {
  const sources = (presetSources.length > 0 ? presetSources : [{
    id: 'standard',
    name: 'Standard',
    isDefault: true,
  }]).filter(preset => preset && preset.id);
  // Compare each effective preset against its current upstream declaration.
  // A row that lives only in the machine-maintained home layer is generated by
  // this plugin: an upstream rename or removal changes it without being a
  // customisation the profile owner would lose, so it is rebuilt on save
  // instead of being reported as drift.
  const separateHome = snapshot.paths?.patchPath !== snapshot.paths?.profilePatchPath;
  const records = sources.map(preset => {
    const baseline = presetBaseline(preset, presetOverrides(snapshot.docs, preset.id));
    const currentConfig = effectivePresetConfig(profileText, homeText, preset.id);
    const rawCurrent = isRecord(currentConfig) && Array.isArray(currentConfig.plugins) ? currentConfig.plugins : null;
    const current = rawCurrent ? routePresetPlugins(rawCurrent) : rawCurrent;
    const homeOwned = separateHome && currentPresetRow(homeText, preset.id) !== null;
    const drift = baseline && current && !homeOwned ? presetDrift(current, baseline.plugins) : [];
    return {
      preset,
      baseline,
      currentConfig,
      current,
      drift,
    };
  });
  const presets = records.map(({ preset, baseline, currentConfig, current, drift }) => ({
    id: preset.id,
    ...(preset.name ? { name: preset.name } : {}),
    ...(preset.description ? { description: preset.description } : {}),
    ...(preset.order === undefined ? {} : { order: preset.order }),
    isDefault: preset.isDefault === true,
    ...(preset.broken ? { broken: preset.broken } : {}),
    hasOverride: Boolean(effectivePresetRow(profileText, homeText, preset.id)),
    // The upstream declaration the profile row is derived from, and the
    // differences between the two. An empty drift with an upstream means the
    // row is the upstream declaration; a drift means the profile holds
    // customisations the upstream does not, and a rewrite would drop them.
    upstream: Boolean(baseline),
    drift,
    inSync: baseline
      ? Boolean(current) && sameExceptManagedFields(current, baseline.plugins) && samePresetMeta(currentConfig, baseline)
      : true,
  }));
  return {
    patchPath: snapshot.paths.patchPath,
    profilePatchPath: snapshot.paths.profilePatchPath,
    backupBase: snapshot.paths.backupBase,
    fallbackRatio: snapshot.global.fallbackRatio,
    presets,
    profilePresets: profilePresetIds(homeText).length > 0
      ? profilePresetIds(homeText)
      : profilePresetIds(profileText),
    global: {
      retainTokens: snapshot.global.retainTokens,
      headroomTokens: snapshot.global.headroomTokens,
      summarizerMaxTokens: snapshot.global.summarizerMaxTokens,
      summarizerUnlimited: snapshot.global.summarizerUnlimited,
    },
    models: snapshot.models.map(model => ({
      provider: model.provider,
      model: model.model,
      name: model.name,
      window: model.window,
      actualReserve: model.actualReserve,
      reserveTokens: model.actualReserve,
      reserveSource: model.reserveSource,
      enabled: model.enabled,
      compactAtTokens: model.compactAtTokens,
      thresholdRatio: model.thresholdRatio,
      efforts: model.efforts,
    })),
  };
}

function generateBlock(config, range, newline) {
  const body = yaml
    .dump(config, { lineWidth: -1, noRefs: true, sortKeys: false })
    .replace(/\n$/, '')
    .split('\n');
  const comments = [
    '# Managed by 代理调度台 (Agent Control Center), Compaction targets page.',
    '# DSH stores ratios; absolute token targets are converted when saving.',
  ];
  const lines = [
    `${' '.repeat(range.cfgIndent)}config:`,
    ...comments.map(comment => `${' '.repeat(range.cfgIndent + 2)}${comment}`),
    ...body.map(line => `${' '.repeat(range.cfgIndent + 2)}${line}`),
  ];
  return lines.join(newline);
}

function replaceBlock(text, range, blockText) {
  const lines = String(text).split('\n');
  const blockLines = blockText.split('\n');
  // A CRLF document keeps CRLF at the seam: the generated block carries CRLF
  // between its lines but not after the last one, and joining it to the next
  // line with a bare LF would leave one mixed ending behind.
  if (range.end < lines.length
    && lines[range.end].endsWith('\r')
    && !blockLines[blockLines.length - 1].endsWith('\r')) {
    blockLines[blockLines.length - 1] = `${blockLines[blockLines.length - 1]}\r`;
  }
  return [...lines.slice(0, range.cfgIdx), ...blockLines, ...lines.slice(range.end)].join('\n');
}

export function outsideText(text, range) {
  const lines = String(text).split('\n');
  return [...lines.slice(0, range.cfgIdx), ...lines.slice(range.end)].join('\n');
}

export function stripCompactionConfig(docs) {
  const clone = globalThis.structuredClone(docs);
  const preset = clone.find(candidate => candidate && candidate.id === 'preset-standard');
  const group = preset?.config?.plugins?.find(candidate => candidate && candidate.id === 'compaction');
  const row = group?.config?.find(candidate => candidate && candidate.id === 'compaction-basic');
  if (row) row.config = { __omitted: true };
  return clone;
}

export function assertOnlyBlockChanged(originalText, candidateText, originalDocs, candidateDocs) {
  const range = findBlockRange(originalText);
  const before = outsideText(originalText, range);
  const afterRange = findBlockRange(candidateText);
  const after = outsideText(candidateText, afterRange);
  if (before !== after) {
    fail('候选 patch 在 compaction-basic 配置块之外发生了文本变化，拒绝写入', {
      code: 'agent-control-center/outside-block-changed',
    });
  }
  const beforeStructure = JSON.stringify(canonical(stripCompactionConfig(originalDocs)));
  const afterStructure = JSON.stringify(canonical(stripCompactionConfig(candidateDocs)));
  if (beforeStructure !== afterStructure) {
    fail('候选 patch 在 compaction-basic 配置块之外的顶层结构发生变化，拒绝写入', {
      code: 'agent-control-center/outside-structure-changed',
    });
  }
}
