import { defineTool } from '@deepseek-ai/dsh-tools';
import z from '@deepseek-ai/schemastery';
import contract from '../../tool-contract.cjs';
import { DshWikiHost } from './host.mjs';
import { BoneWikiRemote } from './remote.ts';
import { installMemory } from './memory.mjs';

export const name = 'bone-project-wiki';
export const inject = ['tools', 'fs', 'settings', 'systemPrompt', 'sandboxPolicy', 'agents'];
export const Config = z.object({
  personalPreferences: z.string().max(10000).default('').volatile(),
  automaticMemory: z.boolean().default(true).volatile(),
});

// Convert the shared JSON Schema into DSH's property-shaped declaration.
function property(node, required) {
  const { properties, items, required: requiredNames, additionalProperties, maxLength, maxItems, ...rest } = node;
  return {
    ...rest, ...(required ? { required: true } : {}),
    ...(maxLength ? { description: `Maximum ${maxLength} characters.` } : maxItems ? { description: `Maximum ${maxItems} entries.` } : {}),
    ...(items ? { items: property(items, false) } : {}),
    ...(properties ? { properties: Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, property(value, requiredNames?.includes(key))])), additionalProperties } : {}),
  };
}
export function toolDefinition(host) {
  return defineTool({
    name: 'project_wiki', description: contract.description,
    parameters: Object.fromEntries(Object.entries(contract.schema.properties).map(([key, value]) => [key, property(value, contract.schema.required.includes(key))])),
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    execute: async (input, exec) => JSON.stringify(await host.invokeAgent(exec.agent, input, exec.signal)),
  });
}

export function apply(ctx, config) {
  let host;
  const descriptor = () => {
    const item = ctx.settings.describe().find(row => row.ns === 'bone-project-wiki');
    if (!item) throw new Error('SETTINGS_UNAVAILABLE');
    return item;
  };
  host = new DshWikiHost(ctx, {
    get: async () => {
      const row = descriptor();
      host.current().settingsRevision = row.revision;
      return { personalPreferences: row.value?.personalPreferences || '' };
    },
    set: async value => {
      try { await ctx.settings.update('bone-project-wiki', value, host.current().settingsRevision); }
      catch (error) { if (error?.code === 'SETTINGS_CONFLICT') throw new Error('REVISION_CONFLICT'); throw error; }
    },
  });
  ctx.effect(() => () => host.dispose(), 'bone wiki: requests');
  ctx.effect(() => ctx.tools.register(toolDefinition(host)), 'bone wiki: tool');
  ctx.plugin(BoneWikiRemote, host);
  installMemory(ctx, host, () => config.automaticMemory.get());
  ctx.on('agent/disposed', ({ agent }) => host.release(agent));
}
