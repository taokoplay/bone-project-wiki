import core from '../../core.cjs';
import policy from '../../memory-policy.cjs';
import selection from '../../memory-selection.cjs';
import maintenance from '../../memory-maintenance.cjs';
import { writeTrace, removeOwnedTrace } from './memory-traces.mjs';

const { ROOT } = core;
const { MAINTENANCE_GUIDANCE } = maintenance;
const genuineMessages = messages => (messages || []).filter(message => message?.role === 'user' && message.source?.kind === 'user');
const messageText = messages => messages.flatMap(message => message.content || []).filter(block => block?.type === 'text').map(block => block.text).join('\n');
const errorCode = error => /^[A-Z][A-Z0-9_]+/.exec(error?.code || error?.message || '')?.[0] || 'MEMORY_OPERATION_FAILED';

async function inProject(host, agent, signal, work) {
  return host.run(agent, signal, call => host.service.requests.inProject((project, workspacePath) =>
    project.queue.enqueue(() => {
      call.check();
      return host.service.requests.scoped(workspacePath, call.signal, false, () => work(workspacePath, call));
    })));
}

export async function prepareMemory(host, agent, query, signal, paths = []) {
  let owned;
  try {
    return await inProject(host, agent, signal, async (workspacePath, call) => {
      if (await host.service.exists(`${ROOT}/project.json`, workspacePath) === null) return '';
      const input = { workspacePath, query: query.slice(0, 32000), paths, memoryMode: 'automatic', explain: true };
      const result = await host.service.memoryViews.context(input);
      if (result.text && result.explanation) {
        try { await writeTrace(host, call, result.explanation, agent.session.id, publication => { owned = publication; }); }
        catch (error) {
          if (call.signal.aborted || ['CANCELLED', 'WORKSPACE_CHANGED', 'PLUGIN_UNLOADED'].includes(errorCode(error))) throw error;
          host.ctx.logger?.('bone-project-wiki').warn(`Recall diagnostics unavailable (${errorCode(error)}).`);
        }
        const fresh = await host.service.memoryViews.context(input);
        call.check();
        if (fresh.explanation?.contextHash !== result.explanation.contextHash || fresh.explanation?.snapshotHash !== result.explanation.snapshotHash) throw new Error('STALE_RECALL_CONTEXT');
      }
      call.check();
      return result.text || '';
    });
  } catch (error) {
    try { await removeOwnedTrace(host, agent, owned); }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'TRACE_CLEANUP_FAILED'); }
    if (error.message === 'STALE_RECALL_CONTEXT') return '';
    throw error;
  }
}

export async function saveCandidates(host, agent, candidates, signal) {
  const valid = candidates.filter(candidate => policy.usableMemory(candidate)
    && candidate.content.length <= policy.MEMORY_CONTENT_LIMIT
    && policy.memoryRequest(`Remember: ${candidate.content}`).content === candidate.content).slice(0, 3);
  if (!valid.length) return 0;
  return inProject(host, agent, signal, async (workspacePath, call) => {
    await host.service.init(workspacePath);
    const { entries } = await host.service.scan('memory', workspacePath);
    const bodies = await Promise.all(entries.map(async entry => core.decode(await host.service.readFile(entry.path, workspacePath), entry.path)));
    const existing = new Set(bodies.map(entry => policy.normalizedText(entry.content).toLowerCase()));
    let saved = 0;
    for (const candidate of valid) {
      call.check();
      const key = policy.normalizedText(candidate.content).toLowerCase();
      if (existing.has(key)) continue;
      await host.service.save({ workspacePath, kind: 'memory', category: 'memory', status: 'confirmed',
        title: policy.memoryTitle(candidate.title, candidate.content), content: candidate.content,
        tags: ['automatic'], source: 'automatic-agent-memory' });
      existing.add(key); saved++;
    }
    return saved;
  });
}

/** Agent-owned prompt providers, no global project facts and no replay capture. */
export function installMemory(ctx, host, enabled = () => true) {
  const states = new Map(), disposed = new WeakSet();
  let closed = false, generation = 0, active = Boolean(enabled());
  const warnings = error => {
    if (errorCode(error) !== 'CANCELLED') ctx.logger?.('bone-project-wiki').warn(`Automatic memory unavailable (${errorCode(error)}).`);
  };
  function invalidate(state) {
    state.controller.abort(); state.controller = new AbortController(); state.sequence++;
    state.text = ''; state.query = ''; state.initialQuery = ''; state.paths = []; state.turn = null; state.guidance = false; state.admission = null;
  }
  function syncEnabled() {
    const next = Boolean(enabled());
    if (next !== active) {
      active = next; generation++;
      for (const state of states.values()) invalidate(state);
    }
    return !closed && active;
  }
  function attach(agent) {
    if (closed || disposed.has(agent)) return;
    let state = states.get(agent);
    if (state) return state;
    state = { text: '', controller: new AbortController(), sequence: 0,
      turn: null, query: '', initialQuery: '', paths: [], guidance: false, admission: null };
    const own = state;
    state.dispose = agent.ctx.get('systemPrompt').context({
      name: 'bone-project-wiki', order: 70, interpolate: false,
      text: assembly => syncEnabled() && assembly.agent === agent && states.get(agent) === own && !own.controller.signal.aborted ? own.text : '',
    });
    states.set(agent, state);
    return state;
  }
  function release(agent) {
    disposed.add(agent);
    const state = states.get(agent);
    if (!state) return;
    invalidate(state); state.controller.abort(); state.dispose(); states.delete(agent);
  }
  ctx.on('agent/created', ({ agent }) => { attach(agent); });
  // Re-enable also covers agents created before this plugin activation and before assembly.
  for (const agent of ctx.agents?.list() || []) attach(agent);
  ctx.on('settings/document-updated', ns => { if (ns === 'bone-project-wiki') syncEnabled(); });
  ctx.on('agent/pre-step', async (payload, next) => {
    const enteredEnabled = syncEnabled(), enteredGeneration = generation;
    const state = enteredEnabled ? attach(payload.agent) : null;
    if (state && state.turn !== payload.turn) { invalidate(state); state.turn = payload.turn; }
    const ticket = Symbol('admission');
    if (state) state.admission = { ticket, turn: payload.turn };
    let decision;
    try { decision = await next(); }
    catch (error) {
      if (state?.admission?.ticket === ticket) invalidate(state);
      throw error;
    }
    if (closed || !syncEnabled() || enteredGeneration !== generation || !state
      || states.get(payload.agent) !== state || state.admission?.ticket !== ticket) return decision;
    state.admission = null; state.text = '';
    if (decision.kind !== 'enter') {
      invalidate(state);
      return decision;
    }
    if (state.turn !== payload.turn) { invalidate(state); state.turn = payload.turn; }
    else { state.controller.abort(); state.controller = new AbortController(); }
    const messages = genuineMessages(decision.messages);
    const incoming = messageText(messages).slice(0, 32000);
    if (incoming) {
      if (!state.initialQuery) { state.initialQuery = incoming.slice(0, 16000); state.query = incoming; }
      else state.query = [...new Set([state.initialQuery, incoming.slice(0, 16000)])].join('\n').slice(0, 32000);
      state.paths = [...new Set([...state.paths, ...selection.taskPaths(incoming)])].slice(0, 16);
      state.guidance = true;
    }
    // Only an admitted genuine user message grants maintenance; tool/replay input cannot start it.
    if (!state.guidance) return decision;
    const sequence = ++state.sequence;
    const signal = AbortSignal.any([...(payload.signal ? [payload.signal] : []), state.controller.signal]);
    try {
      signal.throwIfAborted();
      const text = await prepareMemory(host, payload.agent, state.query, signal, state.paths);
      if (!signal.aborted && !closed && syncEnabled() && generation === enteredGeneration && states.get(payload.agent) === state && state.sequence === sequence) {
        state.text = [text, MAINTENANCE_GUIDANCE].filter(Boolean).join('\n\n');
      }
    } catch (error) {
      if (state.sequence === sequence) invalidate(state);
      warnings(error);
    }
    return decision;
  });
  ctx.on('session/event', (session, event) => {
    if (closed || event.type !== 'turn/end') return;
    syncEnabled();
    for (const [agent, state] of states) {
      if (agent.session !== session) continue;
      if (state.turn === event.data.turn || state.admission?.turn === event.data.turn) invalidate(state);
    }
  });
  ctx.on('agent/error', ({ agent, turn }) => {
    const state = states.get(agent);
    if (!state) return;
    if (state.turn === turn || state.admission?.turn === turn) invalidate(state);
  });
  ctx.on('agent/disposed', ({ agent }) => release(agent));
  ctx.effect(() => () => {
    closed = true; generation++;
    for (const agent of states.keys()) release(agent);
  }, 'bone wiki: memory');
  return { states, release };
}
