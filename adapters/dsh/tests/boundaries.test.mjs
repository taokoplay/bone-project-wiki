import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './fixture.mjs';

test('unsupported directory deletion rejects before removing any knowledge', async t => {
  const f = await fixture(t);
  await f.call(f.a, 'init');
  const saved = await f.call(f.a, 'save', { title: 'Keep this file', category: 'retained', content: 'original' });
  await assert.rejects(f.call(f.a, 'deleteCategory', { category: 'retained' }), /DIRECTORY_DELETE_UNAVAILABLE/);
  assert.equal((await f.call(f.a, 'read', { id: saved.id })).content, 'original');
  assert.equal((await f.call(f.a, 'snapshot')).hostCapabilities.directoryDelete, false);
});

test('cancelling a DSH save during its body read preserves the original file', async t => {
  const f = await fixture(t);
  await f.call(f.a, 'init');
  const saved = await f.call(f.a, 'save', { title: 'Cancel this edit', content: 'original' });
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const original = f.provider.readBytes.bind(f.provider);
  f.provider.readBytes = async (...args) => {
    if (f.provider.processPath(args[0]) === path.join(f.a.session.header.cwd, saved.path)) { entered(); await gate; }
    return original(...args);
  };
  const controller = new AbortController();
  const pending = f.host.invoke(f.a, 'wiki.save', { action: 'save', workspacePath: f.a.session.header.cwd, id: saved.id, title: saved.title, content: 'cancelled overwrite', expectedRevision: saved.revision }, controller.signal);
  const rejected = assert.rejects(pending, /CANCELLED|aborted/i);
  await started; controller.abort(); release(); await rejected;
  assert.match(await fs.readFile(path.join(f.a.session.header.cwd, saved.path), 'utf8'), /original/);
});

test('readback verification never overwrites another writer after our publication', async t => {
  const f = await fixture(t);
  await f.call(f.a, 'init');
  const saved = await f.call(f.a, 'save', { title: 'Readback race', content: 'original' });
  const original = f.provider.writeText.bind(f.provider);
  let injected = false;
  f.provider.writeText = async (target, ...args) => {
    const outcome = await original(target, ...args);
    if (!injected && f.provider.processPath(target) === path.join(f.a.session.header.cwd, saved.path)) {
      injected = true;
      const raw = await fs.readFile(f.provider.processPath(target), 'utf8');
      await fs.writeFile(f.provider.processPath(target), raw.replace('our proposed edit', 'external winner'));
    }
    return outcome;
  };
  await assert.rejects(f.call(f.a, 'save', { id: saved.id, title: saved.title, content: 'our proposed edit', expectedRevision: saved.revision }), /REVISION_CONFLICT/);
  assert.match(await fs.readFile(path.join(f.a.session.header.cwd, saved.path), 'utf8'), /external winner/);
});

test('same-size loose asset changes receive distinct content revisions', async t => {
  const f = await fixture(t);
  await f.call(f.a, 'init');
  const name = path.join(f.a.session.header.cwd, '.bone-project-wiki/knowledge/general/loose.png');
  await fs.mkdir(path.dirname(name), { recursive: true });
  await fs.writeFile(name, Buffer.from([1, 2, 3, 4]));
  const before = await f.call(f.a, 'read', { id: 'loose.png', section: 'knowledge' });
  await fs.writeFile(name, Buffer.from([4, 3, 2, 1]));
  const after = await f.call(f.a, 'read', { id: 'loose.png', section: 'knowledge' });
  assert.notEqual(after.revision, before.revision);
  assert.notEqual(after.files[0].dataUrl, before.files[0].dataUrl);
});

test('a loose workbook cannot combine byte chunks from two provider versions', async t => {
  const f = await fixture(t);
  await f.call(f.a, 'init');
  const name = path.join(f.a.session.header.cwd, '.bone-project-wiki/knowledge/general/changing.xlsx');
  await fs.mkdir(path.dirname(name), { recursive: true });
  await fs.writeFile(name, Buffer.alloc(150000, 1));
  const stat = f.provider.stat.bind(f.provider), read = f.provider.readByteRange.bind(f.provider);
  let readFirst = false, replaced = false;
  f.provider.readByteRange = async (...args) => { const bytes = await read(...args); readFirst = true; return bytes; };
  f.provider.stat = async (...args) => {
    const info = await stat(...args);
    if (readFirst && !replaced && f.provider.processPath(args[0]) === name) { replaced = true; await fs.writeFile(name, Buffer.alloc(150000, 2)); }
    return info;
  };
  const result = await f.call(f.a, 'read', { id: 'changing.xlsx', section: 'knowledge' });
  assert.equal(result.spreadsheetPreview.error, 'SPREADSHEET_PREVIEW_UNAVAILABLE');
});

test('loose file deletion preserves a replacement made after metadata confirmation', async t => {
  const f = await fixture(t);
  await f.call(f.a, 'init');
  const name = path.join(f.a.session.header.cwd, '.bone-project-wiki/knowledge/general/loose.bin');
  await fs.mkdir(path.dirname(name), { recursive: true });
  await fs.writeFile(name, 'initial');
  const entry = await f.call(f.a, 'read', { id: 'loose.bin', section: 'knowledge' });
  const stat = f.provider.stat.bind(f.provider), list = f.provider.listDir.bind(f.provider);
  let listed = false, replaced = false;
  f.provider.listDir = async (...args) => {
    const rows = await list(...args);
    if (rows.some(row => row.name === 'loose.bin' && row.version !== undefined)) listed = true;
    return rows;
  };
  f.provider.stat = async (...args) => {
    if (listed && !replaced && f.provider.processPath(args[0]) === name) { replaced = true; await fs.writeFile(name, 'external winner'); }
    return stat(...args);
  };
  await assert.rejects(f.call(f.a, 'delete', { id: entry.id, section: 'knowledge', expectedRevision: entry.revision }), /REVISION_CONFLICT/);
  assert.equal(replaced, true);
  assert.equal(await fs.readFile(name, 'utf8'), 'external winner');
});
