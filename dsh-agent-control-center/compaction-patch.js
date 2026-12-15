// Stable compaction persistence API. Reads are side-effect free; only an
// explicit applyTargets SAVE may write or migrate generated preset rows.
export { TargetError } from './compaction/domain.js';
export { getSnapshot, applyTargets } from './compaction/persistence.js';
import { buildSnapshot, pathsFromOptions } from './compaction/persistence.js';
import { normalizeRequest, sameSemantic, ratioForPoint, effectivePoint, selectedPresetIds, verifyPresetConfigs } from './compaction/domain.js';
import {
  SCHEMA, parseDocuments, findBlockRange, assertOnlyBlockChanged, outsideText,
  stripCompactionConfig, findPresetRowRange, profilePresetIds, disableToolPruner, buildPresetRow,
  rowId, indexRows, rowLabel, assertNonselectedRowsUnchanged, ensureCompactionBasicNames,
  assertOnlyManagedFieldsChanged, stripManagedFields, parseEntryList, presetOverrides,
  applyPresetOverrides, presetBaseline, presetDrift, currentPresetRow, currentPresetPlugins,
  sameExceptManagedFields, replacePresetRow, findListItemRange, findKeyBlockRange,
} from './compaction/patch-document.js';

export const __test = {
  SCHEMA,
  parseDocuments,
  buildSnapshot,
  normalizeRequest,
  sameSemantic,
  findBlockRange,
  ratioForPoint,
  effectivePoint,
  assertOnlyBlockChanged,
  outsideText,
  stripCompactionConfig,
  pathsFromOptions,
  pathsFromEnv: pathsFromOptions,
  findPresetRowRange,
  profilePresetIds,
  disableToolPruner,
  buildPresetRow,
  selectedPresetIds,
  verifyPresetConfigs,
  rowId,
  indexRows,
  rowLabel,
  assertNonselectedRowsUnchanged,
  ensureCompactionBasicNames,
  assertOnlyManagedFieldsChanged,
  stripManagedFields,
  parseEntryList,
  presetOverrides,
  applyPresetOverrides,
  presetBaseline,
  presetDrift,
  currentPresetRow,
  currentPresetPlugins,
  sameExceptManagedFields,
  replacePresetRow,
  findListItemRange,
  findKeyBlockRange,
};
