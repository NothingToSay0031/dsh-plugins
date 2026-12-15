// Compaction target persistence for the DSH desktop profile.
//
// This module is deliberately read-only except for `applyTargets()`: loading the
// Host plugin must never create, normalize, or "repair" a file. The only write
// entry point is a SAVE request from the Settings page.
import { existsSync } from 'node:fs';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dumpEntryList } from '../preset-baseline.js';
import { needsRoutingMigration } from '../preset-routing.js';
import {
  TargetError, fail, isRecord, buildSnapshotFromDocuments, normalizeRequest, policyKey,
  selectedPresetIds, sameSemantic, buildNextConfig, currentCompaction, verifyPresetConfigs,
  verifySnapshot, publicApplyResult,
} from './domain.js';
import {
  PLUGIN_ROW_ID, parseDocuments, publicSnapshot, presetOverrides, presetBaseline,
  effectivePresetConfig, effectivePresetPlugins, presetDrift, sameExceptManagedFields,
  samePresetMeta, currentPresetRow, currentPresetPlugins, modifyPresetContent,
  assertOnlyManagedFieldsChanged, replacePresetRow, appendPresetRow, buildPresetRow,
  migratePresetRow, assertNonselectedRowsUnchanged,
} from './patch-document.js';

const PATCH_BASENAME = 'cordis.patch.yml';
const BACKUP_SUFFIX = '.bak';

async function readPatch(patchPath, options = {}) {
  try {
    return await readFile(patchPath, 'utf8');
  } catch (error) {
    // The home layer is created by the first save, so a missing file is not an
    // error there.
    if (options.optional && error?.code === 'ENOENT') return '';
    fail(`读取 profile patch 失败：${patchPath}：${error instanceof Error ? error.message : String(error)}`, {
      code: 'agent-control-center/patch-read',
      patchPath,
    });
  }
}

async function writeAtomic(target, text) {
  const temp = `${target}.tmp-agent-control-center-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    await writeFile(temp, text, 'utf8');
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

function backupStamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  const day = [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join('');
  const time = [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
  return `${day}-${time}`;
}

async function chooseBackupPath(base) {
  const stamp = backupStamp();
  let candidate = `${base}-${stamp}`;
  for (let index = 1; existsSync(candidate); index += 1) {
    candidate = `${base}-${stamp}-${index}`;
  }
  return candidate;
}

async function restoreOriginal(patchPath, originalText) {
  await writeAtomic(patchPath, originalText);
}

function verifyPresetMigrations(docs, selected) {
  for (const presetId of selected) {
    const plugins = docs.find(row => row?.id === `preset-${presetId}`)?.config?.plugins;
    if (Array.isArray(plugins) && needsRoutingMigration(plugins)) {
      fail(`preset-${presetId}: 预设工具模块回读不一致`, {
        code: 'agent-control-center/readback-mismatch',
        preset: presetId,
      });
    }
  }
}

export function pathsFromOptions(options = {}) {
  const env = options.env || process.env;
  const envPatchPath = env.DSH_PROFILE_DIR
    ? path.join(env.DSH_PROFILE_DIR, PATCH_BASENAME)
    : undefined;
  const profilePatchPath = options.patchPath || envPatchPath;
  if (!profilePatchPath) {
    fail('无法定位 profile patch：DSH_PROFILE_DIR 未设置，且 Host 没有提供 configEditor.documentPath', {
      code: 'agent-control-center/profile',
    });
  }
  const resolvedProfilePath = path.resolve(profilePatchPath);
  // The home layer is applied after the profile layer and wins over it, so the
  // generated preset rows live there: the profile file keeps only what a person
  // wrote. Without a home path the plugin writes the profile file itself.
  const resolvedHomePath = options.homePatchPath
    ? path.resolve(options.homePatchPath)
    : resolvedProfilePath;
  return {
    profilePatchPath: resolvedProfilePath,
    patchPath: resolvedHomePath,
    backupBase: `${resolvedHomePath}${BACKUP_SUFFIX}`,
  };
}

/**
 * Read the current profile patch and return the editable model table.
 * This function performs no writes.
 */
export async function getSnapshot(options = {}) {
  const paths = pathsFromOptions(options);
  const profileText = await readPatch(paths.profilePatchPath);
  const homeText = await readPatch(paths.patchPath, { optional: true });
  const snapshot = buildSnapshot(profileText, homeText, paths);
  return publicSnapshot(snapshot, options.presets, profileText, homeText);
}

/**
 * Validate and persist one SAVE request. No caller outside this function writes
 * the generated home-layer preset patch.
 */
export async function applyTargets(body, options = {}) {
  if (isRecord(body) && Object.hasOwn(body, 'subagentRoutes')) {
    fail('请通过子代理设置接口保存模型路由。', {
      code: 'agent-control-center/legacy-route-api',
    });
  }
  const paths = pathsFromOptions(options);
  const profileText = await readPatch(paths.profilePatchPath);
  const originalText = await readPatch(paths.patchPath, { optional: true });
  const snapshot = buildSnapshot(profileText, originalText, paths);
  const normalized = normalizeRequest(body, snapshot);
  const actualByKey = new Map(snapshot.models.map(model => [policyKey(model.provider, model.model), model]));
  const selected = selectedPresetIds(body, options);
  const presetSources = Array.isArray(options.presets) ? options.presets : [];
  const dropUndeclared = isRecord(body) && body.dropUndeclared === true;

  // The baseline of every selected preset: the bundle declaration behind the
  // profile row, plus the customisations this plugin's own row declares. The
  // effective declaration is never used as a baseline, because it already
  // carries the profile's own row and would freeze the copy.
  const separateHome = paths.patchPath !== paths.profilePatchPath;
  const plans = [];
  for (const presetId of selected) {
    const source = presetSources.find(preset => preset.id === presetId);
    const overrides = presetOverrides(snapshot.docs, presetId);
    const baseline = source ? presetBaseline(source, overrides) : null;
    const current = effectivePresetPlugins(profileText, originalText, presetId);
    const currentConfig = effectivePresetConfig(profileText, originalText, presetId);
    if (!baseline && !current) {
      fail(`缺少 Agent 预设 ${presetId} 的上游声明与 profile 覆盖，无法生成覆盖`, {
        code: 'agent-control-center/preset-source',
        preset: presetId,
      });
    }
    // A preset row that lives only in the machine-maintained home layer is
    // generated by this plugin. Upstream renames or removals then change the
    // row without representing a customisation the profile owner would lose,
    // so the row is simply rebuilt from the current upstream declaration.
    const homeOwned = separateHome && currentPresetRow(originalText, presetId) !== null;
    const drift = baseline && current && !homeOwned ? presetDrift(current, baseline.plugins) : [];
    if (drift.length > 0 && !dropUndeclared) {
      const detail = drift
        .map(entry => `${entry.path}（${entry.kind === 'changed' ? '取值不同' : '仅存在于 profile'}）`)
        .join('、');
      fail(
        `预设 ${presetId} 的 profile 覆盖与上游声明不一致：${detail}。请把这些定制写进 ${PLUGIN_ROW_ID} 的 config.presetOverrides.${presetId}，或声明丢弃它们。`,
        { code: 'agent-control-center/preset-drift', preset: presetId, drift },
      );
    }
    plans.push({ presetId, source, baseline, current, currentConfig, drift });
  }
  const driftReport = plans
    .filter(plan => plan.drift.length > 0)
    .map(plan => ({ preset: plan.presetId, entries: plan.drift }));
  const baselines = new Map(
    plans.filter(plan => plan.baseline).map(plan => [plan.presetId, plan.baseline]),
  );

  const inSync = plans.every(plan => !plan.baseline
    || (plan.current && sameExceptManagedFields(plan.current, plan.baseline.plugins)
      && samePresetMeta(plan.currentConfig, plan.baseline)));

  if (selected.length === 1 && selected[0] === 'standard'
    && sameSemantic(snapshot, normalized) && inSync
    && plans.every(plan => !plan.current || !needsRoutingMigration(plan.current))) {
    return publicApplyResult({
      changed: false,
      patchPath: paths.patchPath,
      backupPath: null,
      snapshot,
      normalized,
      actualByKey,
      presets: selected,
      drift: driftReport,
    });
  }

  const newline = originalText.includes('\r\n') ? '\r\n' : '\n';
  const nextConfig = buildNextConfig(snapshot, normalized);
  let candidateText = originalText;

  // The canonical plugin name of the compaction-basic row, taken from the
  // preset that still carries it. A preset whose row lost the name cannot be
  // mounted by the Host, so a rebuilt row gets the name back.
  const standardRow = currentCompaction(snapshot.homeDocs, snapshot.docs).row;
  const compactionBasicName = typeof standardRow.name === 'string' && standardRow.name.trim()
    ? standardRow.name.trim()
    : undefined;

  for (const plan of plans) {
    const { presetId, source, baseline, current, currentConfig } = plan;
    // The home layer owns the generated row; a row that still sits in the
    // profile file is carried over into the home layer by this save.
    const homeRow = currentPresetRow(candidateText, presetId);
    const row = homeRow ?? currentPresetRow(profileText, presetId);
    if (!baseline) {
      // No upstream declaration: the profile's own row stays the baseline and
      // only the two managed fields change.
      if (!row) {
        fail(`缺少 Agent 预设 ${presetId} 的上游声明与 profile 覆盖，无法生成覆盖`, {
          code: 'agent-control-center/preset-source',
          preset: presetId,
        });
      }
      const updated = modifyPresetContent(row.text, nextConfig, newline, { compactionBasicName });
      assertOnlyManagedFieldsChanged(row.text, updated, presetId);
      candidateText = homeRow
        ? replacePresetRow(candidateText, presetId, updated)
        : appendPresetRow(candidateText, updated, newline);
      continue;
    }
    if (row && current && sameExceptManagedFields(current, baseline.plugins)
      && samePresetMeta(currentConfig, baseline)) {
      // The row already is the upstream declaration: only the managed fields
      // change, so the row keeps its own wording and the diff stays small.
      const updated = modifyPresetContent(row.text, nextConfig, newline, { compactionBasicName });
      assertOnlyManagedFieldsChanged(row.text, updated, presetId);
      candidateText = homeRow
        ? replacePresetRow(candidateText, presetId, updated)
        : appendPresetRow(candidateText, updated, newline);
      continue;
    }
    // The row drifted from the upstream declaration: it is rewritten from it,
    // so an upstream rename or a new plugin row reaches the profile instead
    // of freezing the previous copy.
    const built = buildPresetRow(source, nextConfig, newline, {
      compactionBasicName,
      baseline: dumpEntryList(baseline.plugins),
      meta: baseline,
    });
    candidateText = replacePresetRow(candidateText, presetId, built)
      ?? appendPresetRow(candidateText, built, newline);
  }

  // Reads and drift checks are side-effect free. Materialize the shared
  // delegation migration only here, as part of this selected-preset SAVE.
  for (const presetId of selected) {
    const plugins = currentPresetPlugins(candidateText, presetId);
    if (plugins && needsRoutingMigration(plugins)) {
      candidateText = migratePresetRow(candidateText, presetId, newline);
    }
  }

  if (candidateText === originalText) {
    return publicApplyResult({
      changed: false,
      patchPath: paths.patchPath,
      backupPath: null,
      snapshot,
      normalized,
      actualByKey,
      presets: selected,
      drift: driftReport,
    });
  }

  const candidateDocs = parseDocuments(candidateText, { allowEmpty: true });
  assertNonselectedRowsUnchanged(snapshot.homeDocs, candidateDocs, selected, baselines);
  verifyPresetConfigs(candidateDocs, selected, normalized, snapshot);
  verifyPresetMigrations(candidateDocs, selected);
  const candidateSnapshot = buildSnapshot(profileText, candidateText, paths);
  verifySnapshot(candidateSnapshot, normalized, '写入前候选校验');

  if (options.validateOnly === true) return { ok: true, validated: true, changed: candidateText !== originalText };

  const backupPath = await chooseBackupPath(paths.backupBase);
  await writeFile(backupPath, originalText, 'utf8');
  try {
    await writeAtomic(paths.patchPath, candidateText);
    if (options.testHooks?.afterWrite) await options.testHooks.afterWrite({ patchPath: paths.patchPath, backupPath });
    const afterText = await readPatch(paths.patchPath);
    const afterDocs = parseDocuments(afterText, { allowEmpty: true });
    assertNonselectedRowsUnchanged(snapshot.homeDocs, afterDocs, selected, baselines);
    verifyPresetConfigs(afterDocs, selected, normalized, snapshot);
    verifyPresetMigrations(afterDocs, selected);
    const afterSnapshot = buildSnapshot(profileText, afterText, paths);
    verifySnapshot(afterSnapshot, normalized, '写入后回读校验');
    const afterByKey = new Map(afterSnapshot.models.map(model => [policyKey(model.provider, model.model), model]));
    return publicApplyResult({
      changed: true,
      patchPath: paths.patchPath,
      backupPath,
      snapshot: afterSnapshot,
      normalized,
      actualByKey: afterByKey,
      presets: selected,
      drift: driftReport,
    });
  } catch (error) {
    let rollbackError = null;
    try {
      await restoreOriginal(paths.patchPath, originalText);
    } catch (restoreError) {
      rollbackError = restoreError;
    }
    const message = error instanceof Error ? error.message : String(error);
    fail(
      rollbackError
        ? `${message}；回滚失败：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}；请用 ${backupPath} 手工恢复`
        : `${message}；已回滚原文件；备份：${backupPath}`,
      {
        code: error instanceof TargetError ? error.code : 'agent-control-center/save-failed',
        rollback: rollbackError ? 'failed' : 'restored',
        backupPath,
      },
    );
  }
}

export function buildSnapshot(profileText, homeText, paths) {
  return buildSnapshotFromDocuments(
    parseDocuments(profileText),
    parseDocuments(homeText, { allowEmpty: true }),
    paths,
  );
}
