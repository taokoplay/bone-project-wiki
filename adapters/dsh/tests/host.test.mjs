import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './fixture.mjs';
import { relativePath } from '../filesystem.mjs';
import core from '../../../core.cjs';


test('DSH actual provider user path: discover, initialize, save, search, read, remember, stale source', async t => {
  const f = await fixture(t);
  assert.equal((await f.call(f.a, 'snapshot', { workspacePath: 'stale-hint' })).initialized, false);
  await f.call(f.a, 'init');
  const saved = await f.call(f.a, 'save', { title: '中文业务规则', category: '产品规则', content: 'The invoice limit is 36 days.' });
  const found = await f.call(f.a, 'search', { query: '36 days' });
  assert.equal(found[0].recordId, saved.recordId);
  const read = await f.call(f.a, 'read', { recordId: saved.recordId, section: 'knowledge' });
  assert.equal(read.content, saved.content);
  const linked = await f.call(f.a, 'remember', { recordId: read.recordId, id: read.id, expectedRevision: read.revision, title: read.title, category: read.category, status: 'confirmed', content: read.content, summary: 'Invoices expire after 36 days.', readWhen: 'When changing invoice handling.' });
  assert.equal(linked.linked, true);
  const memory = await f.call(f.a, 'context', { memoryMode: 'automatic', query: 'invoice', explain: true });
  assert.match(memory.text, /36 days/);
  await fs.writeFile(path.join(f.a.session.header.cwd, saved.path), core.encode({ ...saved, content: 'The invoice limit is 72 days.' }));
  const stale = await f.call(f.a, 'context', { memoryMode: 'automatic', query: 'invoice', explain: true });
  assert.doesNotMatch(stale.text || '', /expire after 36 days/);
  await assert.rejects(f.call(f.a, 'save', { id: saved.id, title: saved.title, category: saved.category, content: 'old draft', expectedRevision: saved.revision }), /REVISION_CONFLICT/);
});

test('DSH session authority and per-project queues stay isolated', async t => {
  const f = await fixture(t);
  await Promise.all([f.call(f.a, 'init'), f.call(f.b, 'init')]);
  const a = await f.call(f.a, 'save', { title: 'Alpha', content: 'Alpha body' });
  let release, entered;
  const hold = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const original = f.provider.readBytes.bind(f.provider);
  f.provider.readBytes = async (...args) => {
    if (f.provider.processPath(args[0]) === path.join(f.a.session.header.cwd, a.path)) { entered(); await hold; }
    return original(...args);
  };
  const pending = f.call(f.a, 'read', { id: a.id });
  await started;
  const b = await f.call(f.b, 'save', { title: 'Beta', content: 'Beta body' });
  assert.equal(b.content, 'Beta body');
  release();
  assert.equal((await pending).content, 'Alpha body');
  await assert.rejects(f.call(f.a, 'save', { workspacePath: f.b.session.header.cwd, title: 'Wrong', content: 'wrong' }), /WORKSPACE_CHANGED/);
  await assert.rejects(f.host.invoke(undefined, 'wiki', { action: 'snapshot' }), /TRUSTED_SESSION_REQUIRED/);
});

test('DSH confines paths and refuses linked roots and read-only writes', async t => {
  const f = await fixture(t);
  for (const value of ['../secret', '/tmp/file', '.bone-project-wiki/../secret', '.bone-project-wiki/./x', '.bone-project-wiki\\x', '.bone-project-wiki/x\0']) assert.throws(() => relativePath(value), /UNSAFE_PATH/);
  await f.call(f.a, 'init');
  const saved = await f.call(f.a, 'save', { title: 'Before', content: 'unchanged' });
  f.setMode('read-only');
  assert.equal((await f.call(f.a, 'read', { id: saved.id })).content, 'unchanged');
  await assert.rejects(f.call(f.a, 'save', { title: 'Denied', content: 'no' }), /READ_ONLY/);
  f.setMode('workspace-write');
  await fs.symlink(f.a.session.header.cwd, path.join(f.b.session.header.cwd, '.bone-project-wiki'));
  await assert.rejects(f.call(f.b, 'snapshot'), /UNSAFE_PATH/);
});

test('DSH CAS rejects external changes between final body read and provider publication', async t => {
  const f = await fixture(t);
  await f.call(f.a, 'init');
  const saved = await f.call(f.a, 'save', { title: 'Conflict', content: 'original' });
  const original = f.provider.writeText.bind(f.provider);
  let injected = false;
  f.provider.writeText = async (target, ...args) => {
    if (!injected && f.provider.processPath(target) === path.join(f.a.session.header.cwd, saved.path)) {
      injected = true;
      await fs.writeFile(f.provider.processPath(target), core.encode({ ...saved, content: 'external winner' }));
    }
    return original(target, ...args);
  };
  await assert.rejects(f.call(f.a, 'save', { id: saved.id, title: saved.title, content: 'stale overwrite', expectedRevision: saved.revision }), /REVISION_CONFLICT/);
  assert.match(await fs.readFile(path.join(f.a.session.header.cwd, saved.path), 'utf8'), /external winner/);
});

test('DSH cancellation and unload stop admitted operations', async t => {
  const f = await fixture(t);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(f.host.invoke(f.a, 'wiki', { action: 'init' }, controller.signal), /CANCELLED/);
  f.host.dispose();
  await assert.rejects(f.call(f.a, 'snapshot'), /CANCELLED/);
  await assert.rejects(fs.stat(path.join(f.a.session.header.cwd, '.bone-project-wiki')), { code: 'ENOENT' });
});
