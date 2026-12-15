import { loadNativeRuntime } from './subagent/native-runtime.js';
import { installNativeAdapter } from './subagent/adapter.js';

// The preset selects this module; the native plugin owns delegation and prompts.
const runtime = await loadNativeRuntime();
export const name = 'local-agent-control-center-tool';
export const Config = runtime.native.Config;
export const inject = [...runtime.native.inject, 'agentControlCenterRouter'];
export async function apply(ctx, config) {
  await installNativeAdapter(ctx, config, runtime);
}
