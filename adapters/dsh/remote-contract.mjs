export const PACKAGE = '@bone/dsh-project-wiki';
const codec = (typeSymbol, maxLength = 20 * 1024 * 1024) => ({
  mode: 'strict', typeSymbol, jsonSchema: { type: 'string' },
  create: () => ({ parse(value) {
    if (typeof value !== 'string' || value.length > maxLength) throw new TypeError('INVALID_WIKI_ARGUMENT');
    return value;
  } }),
});
const string = name => codec(`${PACKAGE}#${name}`);
export const invocation = {
  id: `${PACKAGE}#boneWiki/invoke`, service: 'boneWiki', namespace: 'boneWiki', method: 'invoke',
  invocation: { kind: 'direct' }, scope: { context: 'agent', wire: 'agentId' },
  parameters: [
    { name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent', codec: codec('@deepseek-ai/dsh-session/types#SessionId', 256) },
    { name: 'channel', wire: 'channel', source: 'json', codec: codec(`${PACKAGE}#channel`, 40) },
    { name: 'request', wire: 'request', source: 'json', codec: string('request') },
  ],
  cancellation: { parameter: 'signal' }, result: codec(`${PACKAGE}#result`, 32 * 1024 * 1024),
};
// Explicit versioned wire schema. Both host and client consume this same descriptor.
export const contribution = { package: PACKAGE, descriptors: [invocation] };
export const TYPERT = { package: PACKAGE, face: 'host', schemas: [], invocations: [invocation], model: { services: [], events: [], objects: [] } };
