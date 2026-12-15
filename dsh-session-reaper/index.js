/** Session Reaper: lossless disk-backed event residency with a cooperative global governor. */
import { normalizeConfig } from './config.mjs';
import { applyGovernor } from './runtime.mjs';
import { readFileSync } from 'node:fs';
import { scheduleConfigUpgrade } from './migrate-config.mjs';

export { Config } from './config.mjs';
export const name = 'local-session-reaper';
export const inject = ['sessions', 'sessionData', 'sessionPersistence', 'agents', 'timer'];
const VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig);
  if (!config.enabled) return;
  applyGovernor(ctx, config, { version: VERSION });
  scheduleConfigUpgrade(ctx, rawConfig, { onError: error => {
    try { ctx.logger.warn(`session-reaper: config upgrade was not saved: ${String(error?.message ?? error)}`); } catch {}
  } });
}
