// One-way migration from the previous design, which wrote complete `preset-*`
// rows into the user's home patch. Those rows are recognised by the marker the
// old writer put inside every generated compaction block. Reading them is a
// fallback only; the new plugin never writes preset rows to user files.

import { readFile } from 'node:fs/promises';
import { compactionConfigSchema } from './settings-store.js';
import { parseDocuments } from './patch-document.js';
import { MANAGED_PRESET_IDS, findCompactionConfig } from '../preset-runtime.js';

export const LEGACY_MARKER = '# Managed by 代理调度台 (Agent Control Center), Compaction targets page.';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

async function readText(file) {
  if (!file) return '';
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return '';
    throw error;
  }
}

function legacyRowsInLayer(text, layer) {
  const docs = parseDocuments(text, { allowEmpty: true });
  // Still validate the whole YAML document, even when no migration is needed.
  if (!docs.length || !text.includes(LEGACY_MARKER)) return [];

  // Index the same exact headers and top-level boundaries as findPresetRowRange.
  // Walking backwards retains the first occurrence of a duplicate header and
  // tells us whether a marker belongs to this row without copying every row.
  const lines = text.split('\n');
  const ranges = new Map();
  let end = lines.length, marked = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.includes(LEGACY_MARKER)) marked = true;
    const header = line.trim();
    if (header.startsWith('- id: preset-')) {
      if (marked) ranges.set(header, { start: i, end });
      else ranges.delete(header);
    }
    if (line.startsWith('- ')) { end = i; marked = false; }
  }

  const rows = [];
  for (const doc of docs) {
    if (!isRecord(doc) || typeof doc.id !== 'string' || !doc.id.startsWith('preset-')) continue;
    const rowPresetId = doc.id.slice('preset-'.length);
    const presetId = typeof doc.config?.id === 'string' && doc.config.id.trim()
      ? doc.config.id.trim()
      : rowPresetId;
    const row = ranges.get(`- id: preset-${rowPresetId}`);
    if (!row) continue;
    const entry = parseDocuments(lines.slice(row.start, row.end).join('\n'))[0];
    rows.push({ presetId, layer, rowId: doc.id, entry });
  }
  return rows;
}

/**
 * Find generated preset rows from the old design in both patch layers. Home
 * rows win over profile rows when both name the same preset.
 */
export async function readLegacyPresetRows(paths = {}) {
  const profileText = await readText(paths.profilePatchPath);
  const homeText = await readText(paths.homePatchPath);
  const effective = new Map();
  for (const row of legacyRowsInLayer(profileText, 'profile')) effective.set(row.presetId, row);
  for (const row of legacyRowsInLayer(homeText, 'home')) effective.set(row.presetId, row);
  return [...effective.values()];
}

/** Read old generated rows and the compaction values they carried. */
export async function readLegacySettings(paths = {}) {
  const rows = await readLegacyPresetRows(paths);
  if (rows.length === 0) return null;
  const preferred = rows.find(row => row.presetId === 'standard') ?? rows[0];
  const rawConfig = findCompactionConfig(preferred.entry?.config?.plugins);
  if (!isRecord(rawConfig)) return null;
  let config;
  try {
    config = compactionConfigSchema.parse(rawConfig);
  } catch {
    return null;
  }
  const selected = [...new Set(rows.map(row => row.presetId).filter(id => MANAGED_PRESET_IDS.includes(id)))]
    .sort((a, b) => MANAGED_PRESET_IDS.indexOf(a) - MANAGED_PRESET_IDS.indexOf(b));
  if (selected.length === 0) return null;
  return { selected, config, rows };
}

/**
 * Import old settings once. Returns `migrated: true` after writing the store,
 * or the remaining legacy rows when the store already owns the settings.
 */
export async function migrateLegacySettings(store, paths = {}) {
  const legacy = await readLegacySettings(paths);
  if (!legacy) return null;
  const current = store.get();
  if (current.revision > 0 || current.presets.length > 0) {
    return { migrated: false, rows: legacy.rows };
  }
  const next = {
    version: 1,
    revision: 1,
    presets: legacy.selected,
    config: legacy.config,
  };
  await store.set(next);
  return { migrated: true, settings: next, rows: legacy.rows };
}
