import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

/** Load the Host's shipped Subagent implementation. */
export async function loadNativeRuntime() {
  const anchors = [];
  if (process.env.DSH_INSTALL_DIR) anchors.push(pathToFileURL(path.join(process.env.DSH_INSTALL_DIR, 'package.json')));
  anchors.push(import.meta.url);
  let entry;
  for (const anchor of anchors) {
    try { entry = createRequire(anchor).resolve('@deepseek-ai/dsh-tool-subagent'); break; }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  }
  if (!entry) throw new Error('Agent Control Center requires the Host package @deepseek-ai/dsh-tool-subagent.');
  const nativeRequire = createRequire(entry);
  const [native, subagent] = await Promise.all([
    import(pathToFileURL(entry).href),
    import(pathToFileURL(nativeRequire.resolve('@deepseek-ai/dsh-subagent')).href),
  ]);
  return { native, parentOptions: subagent.parentAgentOptionsForDelegation };
}
