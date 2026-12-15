import { AsyncLocalStorage } from 'node:async_hooks';
import { capabilityParameter, selectNativeArguments } from './selection.js';
import { discoverCandidates } from './discovery.js';
import { extendDelegationWording, discoveryDescription } from './wording.js';

/** Add candidate selection to the two native tool definitions in this composition. */
export async function installNativeAdapter(ctx, config, { native, parentOptions }) {
  const router = ctx.agentControlCenterRouter;
  const selection = new AsyncLocalStorage();
  const toolName = config.toolName ?? 'subagent';
  let policyHandle;

  const tools = serviceFacade(ctx.tools, {
    register(definition, options) {
      if (definition.name === toolName) {
        const execute = definition.execute.bind(definition);
        // Mutate only our newly-created definition: native guidance retains its
        // exact identity and still recognizes scoped overrides correctly.
        if (config.modelSelection === true) {
          definition.parameters.properties.capability = { ...capabilityParameter };
          extendDelegationWording(definition);
        }
        definition.execute = async (args, exec) => {
          if (!exec.agent) return execute(args, exec);
          const selected = await selectNativeArguments(args, config, router, exec.signal);
          return selection.run(selected, () => execute(selected.args, exec));
        };
      } else if (definition.name === 'list_subagent_models') {
        const execute = definition.execute.bind(definition);
        definition.description = discoveryDescription;
        definition.execute = async (args, exec) => discoverCandidates(
          execute, args, exec, router, await policyHandle, parentOptions, ctx.get('llm'),
        );
      }
      return ctx.tools.register(definition, options);
    },
  });
  const sessionProjections = serviceFacade(ctx.sessionProjections, {
    register(definition) {
      const registered = ctx.sessionProjections.register(definition);
      if (definition.key === 'subagentModelSelectionPolicy') policyHandle = registered;
      return registered;
    },
  });
  const subagents = serviceFacade(ctx.subagents, {
    startActivation(spec) {
      const current = selection.getStore();
      // Native preflight may await an adapter; reject a concurrent settings save
      // at the final activation boundary, before any child is created.
      if (current?.revision !== undefined) router.assertCurrent(current.revision);
      return ctx.subagents.startActivation(spec);
    },
  });
  const facade = serviceFacade(ctx, { tools, sessionProjections, subagents });
  await native.apply(facade, config);
}

function serviceFacade(target, additions) {
  return new Proxy(target, {
    get(object, key) {
      if (Object.hasOwn(additions, key)) return additions[key];
      const value = Reflect.get(object, key, object);
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });
}
