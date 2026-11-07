import { AsyncLocalStorage } from 'node:async_hooks';
import { basename, isAbsolute } from 'node:path';
import serviceModule from '../../service.cjs';
import contract from '../../tool-contract.cjs';
import { DshFileSystem, fail } from './filesystem.mjs';
import packageInfo from './package.json' with { type: 'json' };

const CHANNELS = new Set(['wiki', 'wiki.save', 'wiki.search', 'wiki.search.cancel']);
const INPUT_LIMIT = 20 * 1024 * 1024;
function validValue(value, schema) {
  if (schema.type === 'string' && (typeof value !== 'string' || (schema.maxLength !== undefined && value.length > schema.maxLength))) return false;
  if (schema.type === 'boolean' && typeof value !== 'boolean') return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === 'array' && (!Array.isArray(value) || value.length > (schema.maxItems ?? 2000) || !value.every(item => validValue(item, schema.items)))) return false;
  if (schema.type === 'object') {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) return false;
    if ((schema.required || []).some(key => !Object.hasOwn(value, key))) return false;
    if (Object.entries(value).some(([key, item]) => !schema.properties[key] || !validValue(item, schema.properties[key]))) return false;
  }
  return true;
}
export function validateRequest(channel, input) {
  if (!CHANNELS.has(channel) || !input || Object.getPrototypeOf(input) !== Object.prototype) throw fail('INVALID_REQUEST');
  if (Buffer.byteLength(JSON.stringify(input)) > INPUT_LIMIT) throw fail('REQUEST_TOO_LARGE');
  const extra = channel === 'wiki' || channel === 'wiki.save' ? [] : ['clientId', 'sequence'];
  if (Object.keys(input).some(key => !Object.hasOwn(contract.schema.properties, key) && !extra.includes(key))) throw fail('INVALID_REQUEST');
  if (Object.entries(input).some(([key, value]) => key !== 'action' && contract.schema.properties[key] && !validValue(value, contract.schema.properties[key]))) throw fail('INVALID_REQUEST');
  const actions = channel === 'wiki' ? [...contract.actions, 'deleteCategory'] : channel === 'wiki.save' ? ['save'] : ['search'];
  if (channel !== 'wiki.search.cancel' && !actions.includes(input.action)) throw fail('UNKNOWN_ACTION');
  return input;
}

/** One operation facade for tools, native UI, and agent lifecycle hooks. */
export class DshWikiHost {
  constructor(ctx, settings) {
    this.ctx = ctx;
    this.settings = settings;
    this.calls = new AsyncLocalStorage();
    this.lifetime = new AbortController();
    this.agents = new Map();
    this.api = {
      workspace: { get: async () => {
        const call = this.current();
        return { path: call.cwd, name: basename(call.cwd) || call.cwd };
      } },
      fs: new DshFileSystem(() => this.current()),
      plugin: { getSettings: () => settings.get(), setSettings: value => settings.set(value) },
    };
    this.service = new serviceModule.WikiService(this.api);
  }
  current() {
    const call = this.calls.getStore();
    if (!call) throw fail('TRUSTED_SESSION_REQUIRED');
    call.check();
    return call;
  }
  controller(agent) {
    let controller = this.agents.get(agent);
    if (!controller) { controller = new AbortController(); this.agents.set(agent, controller); }
    return controller;
  }
  async run(agent, signal, task) {
    const session = agent?.session;
    const cwd = session?.header?.cwd;
    if (!agent?.ctx || typeof session?.id !== 'string' || typeof cwd !== 'string' || !isAbsolute(cwd)) throw fail('TRUSTED_SESSION_REQUIRED');
    const combined = AbortSignal.any([this.lifetime.signal, this.controller(agent).signal, ...(signal ? [signal] : [])]);
    const context = agent.ctx;
    const call = {
      agent, context, cwd, signal: combined, fs: context.get('fs'), observed: new Map(), published: new Map(), binaryVersions: new Map(),
      check: () => {
        if (combined.aborted) throw fail('CANCELLED');
        if (agent.session !== session || session.header.cwd !== cwd) throw fail('WORKSPACE_CHANGED');
      },
    };
    if (!call.fs) throw fail('FILESYSTEM_UNAVAILABLE');
    call.check();
    return this.calls.run(call, () => task(call));
  }
  async invoke(agent, channel, input, signal, origin = 'panel') {
    validateRequest(channel, input);
    if (input.action === 'deleteCategory') throw fail('DIRECTORY_DELETE_UNAVAILABLE');
    const result = await this.run(agent, signal, call => {
      if (channel === 'wiki.save') return this.service.saveAndSnapshot(input, call.signal);
      if (channel === 'wiki.search') return this.service.requestLatestSearch(input, call.signal);
      if (channel === 'wiki.search.cancel') return this.service.cancelLatestSearch(input);
      return origin === 'agent' ? this.service.requestFromAgent(input, call.signal) : this.service.request(input, call.signal);
    });
    const snapshot = value => ({ ...value, versionInfo: { ...value.versionInfo, client: 'DSH', adapter: packageInfo.version }, hostCapabilities: { directoryDelete: false, externalOpen: false, reveal: false } });
    if (result && typeof result.workspacePath === 'string' && typeof result.initialized === 'boolean') return snapshot(result);
    if (channel === 'wiki.save' && result.snapshot) return { ...result, snapshot: snapshot(result.snapshot) };
    return result;
  }
  invokeAgent(agent, input, signal) { return this.invoke(agent, 'wiki', input, signal, 'agent'); }
  release(agent) {
    this.agents.get(agent)?.abort();
    this.agents.delete(agent);
  }
  dispose() {
    this.lifetime.abort();
    for (const controller of this.agents.values()) controller.abort();
    this.agents.clear();
    this.service.dispose();
  }
}
