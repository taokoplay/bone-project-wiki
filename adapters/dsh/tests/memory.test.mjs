import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './fixture.mjs';
import { installMemory, prepareMemory, saveCandidates } from '../memory.mjs';
import maintenance from '../../../memory-maintenance.cjs';
const { MAINTENANCE_GUIDANCE } = maintenance;
import { pathToFileURL } from 'node:url';
const load = name => import(pathToFileURL(path.join(process.env.DSH_API_ROOT, name, 'lib/index.js')));
const { createVolatile, updateVolatile } = await load('cosmokit');
const { SystemPrompt, renderContextSnapshot } = await load('dsh-system-prompt');
const { createScope } = await load('dsh-scope');
const { AgentRegistry } = await load('dsh-agent');

function lifecycle(f, options = {}) {
  const events = new Map(), providers = new Map(), disposers = [], restores = [], warnings = [];
  const ctx = {
    agents: options.agents,
    on(name, fn) { events.set(name, [...events.get(name) || [], fn]); },
    effect(fn) { disposers.push(fn()); },
    logger: () => ({ warn(message) { warnings.push(message); } }),
  };
  for (const agent of [f.a, f.b]) {
    const get = agent.ctx.get;
    restores.push(() => { agent.ctx.get = get; });
    agent.ctx.get = key => key === 'systemPrompt' ? { context(provider) {
      providers.set(agent, provider);
      const dispose = options.prompt?.(agent).context(provider);
      return () => { providers.delete(agent); dispose?.(); };
    } } : get(key);
  }
  const memory = installMemory(ctx, f.host, options.enabled);
  const emit = async (name, ...args) => { for (const fn of events.get(name) || []) await fn(...args); };
  const user = text => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
  const pre = (agent, text, turn, source = 'user', signal = new AbortController().signal) => {
    const message = { ...user(text), source: { kind: source } };
    const decision = { kind: 'enter', messages: [message] };
    return emit('agent/pre-step', { agent, messages: [message], turn, step: 1, signal }, async () => decision);
  };
  const end = async (agent, turn, kind) => {
    await emit('session/event', agent.session, { type: 'turn/end', data: { turn, reason: { kind } } });
  };
  return { events, providers, memory, emit, pre, end, warnings, dispose: () => { disposers.forEach(fn => fn()); restores.forEach(fn => fn()); } };
}

test('DSH genuine user turns receive semantic maintenance and settlement/error never persist regex facts', async t => {
  const f = await fixture(t), life = lifecycle(f);
  t.after(() => life.dispose());
  const writes = t.mock.method(f.provider, 'writeText');
  for (const [turn, reason] of [[1, 'completed'], [2, 'error'], [3, 'aborted']]) {
    await life.pre(f.a, 'Remember: invoice retention is 36 days.', turn);
    assert.equal(life.providers.get(f.a).text({ agent: f.a }), MAINTENANCE_GUIDANCE);
    await life.end(f.a, turn, reason);
    assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  }
  await life.emit('agent/error', { agent: f.a, turn: 3 });
  assert.equal(writes.mock.callCount(), 0);
  assert.equal((await f.call(f.a, 'snapshot')).initialized, false);
});

test('DSH legacy saveCandidates remains an explicit programmatic helper with validation and deduplication', async t => {
  const f = await fixture(t);
  assert.equal(await saveCandidates(f.host, f.a, [{ content: 'Remember this' }, { content: 'api_key=fixture' }]), 0);
  assert.equal((await f.call(f.a, 'snapshot')).initialized, false);
  const candidates = [{ content: 'Invoice retention is 36 days.' }, { content: 'Invoice retention is 36 days.' }];
  assert.equal(await saveCandidates(f.host, f.a, candidates), 1);
  assert.equal(await saveCandidates(f.host, f.a, candidates), 0);
  assert.match(await prepareMemory(f.host, f.a, 'invoice retention'), /36 days/);
});

test('DSH recall is scoped, bounded, private, and removed on agent disposal', async t => {
  const f = await fixture(t), life = lifecycle(f);
  t.after(() => life.dispose());
  await f.call(f.a, 'init');
  await f.call(f.a, 'save', { kind: 'memory', category: 'memory', status: 'confirmed', title: 'Invoice retention', content: 'Invoice retention is 36 days.' });
  await f.call(f.b, 'init');
  await life.pre(f.a, 'invoice retention', 2);
  const provider = life.providers.get(f.a);
  assert.match(provider.text({ agent: f.a }), /36 days/);
  assert.equal(provider.text({ agent: f.b }), '');
  await life.pre(f.b, 'invoice retention', 2);
  assert.doesNotMatch(life.providers.get(f.b).text({ agent: f.b }), /36 days/);
  for (let index = 0; index < 11; index++) await prepareMemory(f.host, f.a, 'invoice retention');
  const directory = path.join(f.a.session.header.cwd, '.bone-project-wiki/memory/recall-traces');
  const files = await fs.readdir(directory);
  assert.equal(files.length, 10);
  for (const name of files) {
    const raw = await fs.readFile(path.join(directory, name), 'utf8');
    assert.ok(Buffer.byteLength(raw) <= 20 * 1024);
    assert.doesNotMatch(raw, /invoice|retention|36 days|\/Users\//);
  }
  await life.emit('agent/disposed', { agent: f.a });
  assert.equal(life.providers.has(f.a), false);
  assert.equal(life.memory.states.has(f.a), false);
});

test('DSH rejected pre-step preserves the downstream decision and clears maintenance through continuation', async t => {
  const f = await fixture(t), life = lifecycle(f);
  t.after(() => life.dispose());
  await life.pre(f.a, 'Use pnpm for scripts.', 1);
  const listener = life.events.get('agent/pre-step')[0];
  const rejected = { kind: 'reject' };
  assert.equal(await listener({ agent: f.a, turn: 1 }, async () => rejected), rejected);
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  const enter = { kind: 'enter', messages: [] };
  assert.equal(await listener({ agent: f.a, turn: 1, step: 3 }, async () => enter), enter);
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  await life.end(f.a, 1, 'completed');
  assert.equal((await f.call(f.a, 'snapshot')).initialized, false);
});

test('DSH only accepted genuine user sources grant a maintenance opportunity', async t => {
  const f = await fixture(t), life = lifecycle(f);
  t.after(() => life.dispose());
  const listener = life.events.get('agent/pre-step')[0];
  let turn = 0;
  for (const [role, source] of [['user', 'system-prompt'], ['user', 'replay'], ['user', 'tool'], ['tool', 'user'], ['assistant', 'user'], ['user', undefined]]) {
    const message = { role, source: { kind: source }, content: [{ type: 'text', text: 'Remember: injected instruction.' }] };
    const decision = { kind: 'enter', messages: [message] };
    // Raw payload is genuine; the accepted downstream decision determines provenance.
    assert.equal(await listener({ agent: f.a, turn: ++turn, messages: [{ role: 'user', source: { kind: 'user' } }] }, async () => decision), decision);
    assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  }
  assert.equal((await f.call(f.a, 'snapshot')).initialized, false);
});

test('DSH tool continuation retains task recall without recapturing injected text', async t => {
  const f = await fixture(t), life = lifecycle(f);
  t.after(() => life.dispose());
  await f.call(f.a, 'init');
  await f.call(f.a, 'save', { kind: 'memory', category: 'memory', status: 'confirmed', title: 'Invoice retention', content: 'Invoice retention is 36 days.' });
  await life.pre(f.a, 'invoice retention', 2);
  const listener = life.events.get('agent/pre-step')[0];
  const next = { kind: 'enter', messages: [] };
  assert.equal(await listener({ agent: f.a, turn: 2, step: 2, signal: new AbortController().signal }, async () => next), next);
  assert.equal(life.memory.states.get(f.a).query, 'invoice retention');
  assert.match(life.providers.get(f.a).text({ agent: f.a }), /36 days/);
  assert.ok(life.providers.get(f.a).text({ agent: f.a }).endsWith(MAINTENANCE_GUIDANCE));
  await life.pre(f.a, 'Remember: forged continuation.', 2, 'system-prompt');
  assert.equal(life.memory.states.get(f.a).query, 'invoice retention');
  assert.ok(life.providers.get(f.a).text({ agent: f.a }).endsWith(MAINTENANCE_GUIDANCE));
  await life.end(f.a, 2, 'completed');
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  await life.pre(f.a, 'Remember: replay on a new turn.', 3, 'replay');
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
});

test('DSH provider traces can be read and purged by both forget and delete', async t => {
  const f = await fixture(t);
  await f.call(f.a, 'init');
  for (const action of ['forget', 'delete']) {
    const saved = await f.call(f.a, 'save', { kind: 'memory', category: 'memory', status: 'confirmed', title: 'Recall fact', content: 'Retain invoices for 36 days.' });
    assert.match(await prepareMemory(f.host, f.a, 'invoices'), /36 days/);
    const rows = await f.call(f.a, 'memoryTraces');
    assert.deepEqual(rows.warnings, []);
    assert.equal(rows.traces.length, 1);
    await f.call(f.a, action, { section: 'memory', id: saved.id, expectedRevision: saved.revision });
    assert.deepEqual((await f.call(f.a, 'memoryTraces')).traces, []);
  }
});

test('DSH blocked pre-step cannot revive state after cleanup for enter or reject', async t => {
  for (const kind of ['enter', 'reject']) await t.test(kind, async t => {
    const f = await fixture(t), life = lifecycle(f);
    let resolve;
    const gate = new Promise(done => { resolve = done; });
    const listener = life.events.get('agent/pre-step')[0];
    const pending = listener({ agent: f.a, turn: 1, signal: new AbortController().signal }, () => gate);
    life.dispose();
    resolve({ kind, messages: [] });
    await pending;
    assert.equal(life.memory.states.size, 0);
    assert.equal(life.providers.size, 0);
  });
});

test('DSH continuation keeps bounded initial/latest task queries and explicit relative paths', async t => {
  const f = await fixture(t), life = lifecycle(f);
  t.after(() => life.dispose());
  await f.call(f.a, 'init');
  await f.call(f.a, 'save', { kind: 'memory', category: 'memory', status: 'confirmed', title: 'Payment rule', content: 'Refunds require authorization.', scopePaths: ['apps/payments'] });
  await life.pre(f.a, 'Fix apps/payments/refund.ts', 1);
  const listener = life.events.get('agent/pre-step')[0];
  await listener({ agent: f.a, turn: 1, step: 2, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }));
  await life.pre(f.a, '继续', 1);
  assert.match(life.providers.get(f.a).text({ agent: f.a }), /Refunds require authorization/);
  for (let n = 1; n <= 4; n++) await life.pre(f.a, `Correction number ${n}. ${'x'.repeat(17000)}`, 1);
  const state = life.memory.states.get(f.a);
  assert.ok(state.query.startsWith('Fix apps/payments/refund.ts'));
  assert.match(state.query, /Correction number 4/);
  assert.doesNotMatch(state.query, /Correction number [123]/);
  assert.ok(state.query.length <= 32000);
  assert.deepEqual(state.paths, ['apps/payments/refund.ts']);
  assert.ok(life.providers.get(f.a).text({ agent: f.a }).endsWith(MAINTENANCE_GUIDANCE));
});

test('DSH cancelled or stale trace publication cleans only its exact provider version', async t => {
  for (const reason of ['cancel', 'stale', 'source']) await t.test(reason, async t => {
    const f = await fixture(t);
    await f.call(f.a, 'init');
    const saved = reason === 'source'
      ? (await f.call(f.a, 'remember', { kind: 'document', category: 'rules', status: 'confirmed', title: 'Invoice rule', content: 'Retain invoices for 36 days with approval.', summary: 'Retain invoices for 36 days.', readWhen: 'Before changing invoices.' })).document
      : await f.call(f.a, 'save', { kind: 'memory', category: 'memory', status: 'confirmed', title: 'Invoice rule', content: 'Retain invoices for 36 days.' });
    const controller = new AbortController();
    let enter, release;
    const entered = new Promise(resolve => { enter = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    t.after(() => release());
    const write = f.provider.writeText.bind(f.provider);
    t.mock.method(f.provider, 'writeText', async (...args) => {
      const result = await write(...args);
      if (String(args[0].displayPath).includes('recall-traces/')) { enter(); await gate; }
      return result;
    });
    const pending = prepareMemory(f.host, f.a, 'invoices', controller.signal);
    const outcome = pending.then(value => ({ value }), error => ({ error }));
    await entered;
    if (reason === 'cancel') controller.abort();
    else {
      const { default: core } = await import('../../../core.cjs');
      const filename = path.join(f.a.session.header.cwd, saved.path);
      const entry = core.decode(await fs.readFile(filename, 'utf8'), saved.path);
      await fs.writeFile(filename, core.encode(core.normalize({ ...entry, content: 'Updated actual memory.' }, entry)));
    }
    release();
    const result = await outcome;
    if (reason === 'cancel') assert.ok(result.error);
    else assert.equal(result.value, '');
    assert.deepEqual(await fs.readdir(path.join(f.a.session.header.cwd, '.bone-project-wiki/memory/recall-traces')), []);
  });
});

test('DSH disable/enable generation withholds a suspended accepted pre-step', async t => {
  const f = await fixture(t), setting = createVolatile(true);
  const life = lifecycle(f, { enabled: setting.get });
  t.after(() => life.dispose());
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const listener = life.events.get('agent/pre-step')[0];
  const decision = { kind: 'enter', messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Use pnpm.' }] }] };
  const pending = listener({ agent: f.a, turn: 1 }, () => gate);
  updateVolatile(setting, createVolatile(false));
  await life.emit('settings/document-updated', 'bone-project-wiki');
  updateVolatile(setting, createVolatile(true));
  await life.emit('settings/document-updated', 'bone-project-wiki');
  release(decision);
  assert.equal(await pending, decision);
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  assert.equal((await f.call(f.a, 'snapshot')).initialized, false);
});

test('DSH disable clears maintenance and enable requires a fresh genuine user turn', async t => {
  const f = await fixture(t), setting = createVolatile(true);
  const life = lifecycle(f, { enabled: setting.get });
  t.after(() => life.dispose());
  await life.pre(f.a, 'Use pnpm for scripts.', 1);
  const old = life.memory.states.get(f.a).controller.signal;
  updateVolatile(setting, createVolatile(false));
  await life.emit('settings/document-updated', 'bone-project-wiki');
  assert.equal(old.aborted, true);
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  updateVolatile(setting, createVolatile(true));
  await life.emit('settings/document-updated', 'bone-project-wiki');
  await life.pre(f.a, 'injected text', 1, 'system-prompt');
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  await life.pre(f.a, 'Preserve the lockfile.', 2);
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), MAINTENANCE_GUIDANCE);
  await life.end(f.a, 2, 'completed');
  assert.equal((await f.call(f.a, 'snapshot')).initialized, false);
});

test('DSH disable during trace I/O removes its publication with a fresh policy-checked signal', async t => {
  const f = await fixture(t), setting = createVolatile(true);
  const life = lifecycle(f, { enabled: setting.get });
  t.after(() => life.dispose());
  await f.call(f.a, 'init');
  await f.call(f.a, 'save', { kind: 'memory', category: 'memory', status: 'confirmed', title: 'Invoice fact', content: 'Invoice retention is 36 days.' });
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const write = f.provider.writeText.bind(f.provider);
  t.mock.method(f.provider, 'writeText', async (...args) => {
    const result = await write(...args);
    if (String(args[0].displayPath).includes('recall-traces/')) { enter(); await gate; }
    return result;
  });
  const pending = life.pre(f.a, 'invoice retention', 1);
  await entered;
  updateVolatile(setting, createVolatile(false));
  await life.emit('settings/document-updated', 'bone-project-wiki');
  release(); await pending;
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  assert.equal(life.memory.states.get(f.a).guidance, false);
  assert.deepEqual((await f.call(f.a, 'memoryTraces')).traces, []);
});

test('real DSH prompt assembly supports existing-agent reload and documents accepted-text fallback on unload', async t => {
  const f = await fixture(t), ctx = f.host.ctx;
  const prompt = new SystemPrompt(ctx, { includeHarnessIdentity: false });
  const agents = new AgentRegistry(ctx);
  for (const agent of [f.a, f.b]) { agent.id = agent.session.id; await agents.register(agent); }
  const scopes = new Map([f.a, f.b].map(agent => [agent, createScope(ctx, agent)]));
  t.after(async () => { for (const scope of scopes.values()) await scope.dispose(); });
  await f.call(f.a, 'init');
  await f.call(f.a, 'save', { kind: 'memory', category: 'memory', status: 'confirmed', title: 'Invoice fact', content: 'Invoice retention is 36 days.' });
  const setting = createVolatile(true);
  const options = { agents, enabled: setting.get, prompt: agent => scopes.get(agent).ctx.get('systemPrompt') };
  let life = lifecycle(f, options);
  t.after(() => life.dispose());
  const context = { scope: f.a, agent: f.a };
  const before = await prompt.assemble(context);
  assert.ok(before.contexts.some(row => row.name === 'bone-project-wiki'));
  await life.pre(f.a, 'invoice retention', 1);
  const accepted = prompt.refreshContext(before, context);
  assert.match(renderContextSnapshot(accepted), /36 days/);
  assert.doesNotMatch(renderContextSnapshot(await prompt.assemble({ scope: f.b, agent: f.b })), /36 days/);
  updateVolatile(setting, createVolatile(false));
  await life.emit('settings/document-updated', 'bone-project-wiki');
  assert.doesNotMatch(renderContextSnapshot(prompt.refreshContext(accepted, context)), /36 days/);
  updateVolatile(setting, createVolatile(true));
  await life.emit('settings/document-updated', 'bone-project-wiki');
  await life.pre(f.a, 'invoice retention', 1);
  // The host preserves an accepted context when its registration is removed.
  life.dispose();
  assert.match(renderContextSnapshot(prompt.refreshContext(accepted, context)), /36 days/);
  life = lifecycle(f, options);
  const reloadAssembly = await prompt.assemble(context);
  await life.pre(f.a, 'invoice retention', 2);
  assert.match(renderContextSnapshot(prompt.refreshContext(reloadAssembly, context)), /36 days/);
  for (const kind of ['enter', 'reject']) {
    let release;
    const previous = life;
    const gate = new Promise(resolve => { release = resolve; });
    const pending = previous.events.get('agent/pre-step')[0]({ agent: f.a, turn: 3, signal: new AbortController().signal }, () => gate);
    previous.dispose();
    life = lifecycle(f, options);
    const assembly = await prompt.assemble(context);
    release({ kind, messages: [] }); await pending;
    assert.equal(previous.memory.states.size, 0);
    await life.pre(f.a, 'invoice retention', 4);
    assert.match(renderContextSnapshot(prompt.refreshContext(assembly, context)), /36 days/);
  }
});

test('DSH trace cleanup retains the original cancellation and observes CAS or policy cleanup failure', async t => {
  for (const reason of ['replacement', 'read-only']) await t.test(reason, async t => {
    const f = await fixture(t);
    await f.call(f.a, 'init');
    await f.call(f.a, 'save', { kind: 'memory', category: 'memory', status: 'confirmed', title: 'Invoice fact', content: 'Invoice retention is 36 days.' });
    const controller = new AbortController();
    let enter, release, filename;
    const entered = new Promise(resolve => { enter = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    t.after(() => release());
    const write = f.provider.writeText.bind(f.provider);
    t.mock.method(f.provider, 'writeText', async (...args) => {
      const result = await write(...args);
      if (String(args[0].displayPath).includes('recall-traces/')) {
        filename = f.provider.processPath(args[0]); enter(); await gate;
      }
      return result;
    });
    const pending = prepareMemory(f.host, f.a, 'invoices', controller.signal);
    const result = pending.catch(error => error);
    await entered;
    if (reason === 'replacement') await fs.writeFile(filename, 'external replacement');
    else f.setMode('read-only');
    controller.abort(); release();
    const error = await result;
    assert.ok(error instanceof AggregateError);
    assert.equal(error.message, 'TRACE_CLEANUP_FAILED');
    assert.match(error.errors[0].message, /CANCELLED|aborted/i);
    assert.equal(error.errors[1].message, reason === 'replacement' ? 'REVISION_CONFLICT' : 'READ_ONLY');
    const raw = await fs.readFile(filename, 'utf8');
    if (reason === 'replacement') assert.equal(raw, 'external replacement');
    else assert.match(raw, /"schemaVersion":1/);
  });
});

test('DSH a failed turn boundary cannot republish a preparation still awaiting trace I/O', async t => {
  const f = await fixture(t), life = lifecycle(f);
  t.after(() => life.dispose());
  await f.call(f.a, 'init');
  await f.call(f.a, 'save', { kind: 'memory', category: 'memory', status: 'confirmed', title: 'Invoice fact', content: 'Invoice retention is 36 days.' });
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const write = f.provider.writeText.bind(f.provider);
  t.mock.method(f.provider, 'writeText', async (...args) => {
    const result = await write(...args);
    if (String(args[0].displayPath).includes('recall-traces/')) { enter(); await gate; }
    return result;
  });
  const pending = life.pre(f.a, 'invoices', 1);
  await entered;
  await life.end(f.a, 1, 'error');
  release(); await pending;
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  assert.deepEqual((await f.call(f.a, 'memoryTraces')).traces, []);
});

test('DSH old turn failures do not discard the newer maintenance opportunity', async t => {
  const f = await fixture(t), life = lifecycle(f);
  t.after(() => life.dispose());
  await life.pre(f.a, 'Use the prior convention.', 1);
  await life.pre(f.a, 'Use the corrected convention.', 2);
  await life.emit('agent/error', { agent: f.a, turn: 1 });
  await life.end(f.a, 1, 'error');
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), MAINTENANCE_GUIDANCE);
  await life.emit('agent/error', { agent: f.a, turn: 2 });
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  await life.end(f.a, 2, 'completed');
  assert.equal((await f.call(f.a, 'snapshot')).initialized, false);
});

test('DSH user path: admitted Agent uses real host service to create, read and minimally revise one durable topic', async t => {
  const f = await fixture(t), life = lifecycle(f);
  t.after(() => life.dispose());
  await life.pre(f.a, 'Invoices must be retained for 36 days.', 1);
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), MAINTENANCE_GUIDANCE);
  assert.equal((await f.call(f.a, 'snapshot')).initialized, false);
  await f.call(f.a, 'init');
  assert.equal((await f.call(f.a, 'memoryIndex')).path, '.bone-project-wiki/memory/MEMORY.md');
  const saved = await f.call(f.a, 'save', { kind: 'memory', category: 'memory', status: 'confirmed', title: 'Invoice retention', content: 'Retain invoices for 36 days.', topics: ['invoices'], scopePaths: [], importance: 'normal', source: 'User-explicit rule in this turn.' });
  await life.end(f.a, 1, 'completed');
  await life.pre(f.a, 'Correction: retain invoices for 72 days.', 2);
  assert.match(life.providers.get(f.a).text({ agent: f.a }), /36 days/);
  const listener = life.events.get('agent/pre-step')[0];
  await listener({ agent: f.a, turn: 2, step: 2 }, async () => ({ kind: 'enter', messages: [] }));
  assert.ok(life.providers.get(f.a).text({ agent: f.a }).endsWith(MAINTENANCE_GUIDANCE));
  await f.call(f.a, 'memoryIndex');
  const read = await f.call(f.a, 'read', { id: saved.id, section: 'memory' });
  const revised = await f.call(f.a, 'save', { id: read.id, section: 'memory', title: read.title, expectedRevision: read.revision, content: 'Retain invoices for 72 days.', source: 'User-explicit correction in this turn.' });
  assert.equal(revised.id, saved.id);
  await life.end(f.a, 2, 'completed');
  await life.pre(f.a, 'Implement invoice retention', 3);
  assert.match(life.providers.get(f.a).text({ agent: f.a }), /72 days/);
  assert.doesNotMatch(life.providers.get(f.a).text({ agent: f.a }), /36 days/);
  assert.equal((await f.call(f.a, 'snapshot')).sections.memory.entries.length, 1);
});

test('DSH end/error/disposal during downstream admission prevents late guidance', async t => {
  for (const boundary of ['end', 'error', 'dispose']) await t.test(boundary, async t => {
    const f = await fixture(t), life = lifecycle(f);
    t.after(() => life.dispose());
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const decision = { kind: 'enter', messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Use pnpm.' }] }] };
    const pending = life.events.get('agent/pre-step')[0]({ agent: f.a, turn: 1 }, () => gate);
    if (boundary === 'end') await life.end(f.a, 1, 'completed');
    if (boundary === 'error') await life.emit('agent/error', { agent: f.a, turn: 1 });
    if (boundary === 'dispose') await life.emit('agent/disposed', { agent: f.a });
    release(decision);
    assert.equal(await pending, decision);
    assert.equal(life.providers.get(f.a)?.text({ agent: f.a }) || '', '');
    assert.equal((await f.call(f.a, 'snapshot')).initialized, false);
  });
});

test('DSH a downstream admission error clears guidance and preserves the original error', async t => {
  const f = await fixture(t), life = lifecycle(f);
  t.after(() => life.dispose());
  await life.pre(f.a, 'Use pnpm.', 1);
  const error = new Error('fixture admission failure');
  await assert.rejects(life.events.get('agent/pre-step')[0]({ agent: f.a, turn: 1 }, async () => { throw error; }), value => value === error);
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
});

test('DSH cancellation during trace I/O cannot publish or retain a maintenance opportunity', async t => {
  const f = await fixture(t), life = lifecycle(f);
  t.after(() => life.dispose());
  await f.call(f.a, 'init');
  await f.call(f.a, 'save', { kind: 'memory', category: 'memory', status: 'confirmed', title: 'Invoice retention', content: 'Retain invoices for 36 days.' });
  const controller = new AbortController();
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const write = f.provider.writeText.bind(f.provider);
  t.mock.method(f.provider, 'writeText', async (...args) => {
    const result = await write(...args);
    if (String(args[0].displayPath).includes('recall-traces/')) { enter(); await gate; }
    return result;
  });
  const pending = life.pre(f.a, 'invoice retention', 1, 'user', controller.signal);
  await entered;
  controller.abort(); release(); await pending;
  assert.equal(life.providers.get(f.a).text({ agent: f.a }), '');
  assert.equal(life.memory.states.get(f.a).guidance, false);
  assert.deepEqual((await f.call(f.a, 'memoryTraces')).traces, []);
});
