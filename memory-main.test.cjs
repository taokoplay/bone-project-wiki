'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixture } = require('./tests/operation-fixture.cjs');
const MAIN = '.bone-project-wiki/memory/MEMORY.md';

test('main memory user path: initialize, consolidate a topic, revise, archive and forget', async t => {
  const f = await fixture(t, { documents: 0, linked: 0 });
  const initial = await fs.readFile(path.join(f.root, MAIN), 'utf8');
  assert.match(initial, /# Project memory/);
  assert.match(initial, /routing index/i);
  let main = await f.request('memoryIndex');
  assert.equal(main.path, MAIN); assert.equal(main.persisted, true); assert.equal(main.count, 0);
  const entry = await f.request('save', { kind: 'memory', category: 'memory', title: 'Package manager',
    content: 'Use pnpm for workspace scripts.', status: 'confirmed', topics: ['Development'], source: 'Current user decision' });
  assert.equal(entry.mainMemory.persisted, true);
  main = await f.request('memoryIndex');
  assert.equal(main.count, 1); assert.match(main.content, /Development/); assert.match(main.content, /Package manager/);
  assert.ok(main.content.includes(entry.id)); assert.ok(!main.content.includes(entry.content), 'Main memory routes to actual prose instead of copying facts');
  const updated = await f.request('save', { id: entry.id, section: 'memory', kind: 'memory', category: 'memory',
    title: 'Workspace tooling', content: 'Use pnpm and the existing lockfile.', status: 'confirmed', topics: ['Development'], expectedRevision: entry.revision });
  assert.equal(updated.id, entry.id);
  main = await f.request('memoryIndex'); assert.equal(main.count, 1); assert.match(main.content, /Workspace tooling/); assert.doesNotMatch(main.content, /Package manager/);
  await assert.rejects(f.request('save', { ...updated, content: 'An old edit', expectedRevision: entry.revision }), /REVISION_CONFLICT/);
  const archived = await f.request('save', { ...updated, status: 'archived', expectedRevision: updated.revision });
  assert.equal((await f.request('memoryIndex')).count, 0);
  const active = await f.request('save', { ...archived, status: 'confirmed', expectedRevision: archived.revision });
  await f.request('forget', { id: active.id, expectedRevision: active.revision });
  assert.equal((await f.request('memoryIndex')).count, 0);
  assert.doesNotMatch(await fs.readFile(path.join(f.root, MAIN), 'utf8'), /Workspace tooling/);
  const snapshot = await f.request('snapshot');
  assert.equal(snapshot.sections.memory.entries.length, 0); assert.equal(snapshot.sections.memory.corrupted.length, 0);
  assert.doesNotMatch((await f.request('context', { memoryMode: 'automatic' })).text, /Generated routing index|Workspace tooling|Use pnpm/);
});

test('main memory excludes candidates and stale linked sources, while read-only routes use fresh records', async t => {
  const f = await fixture(t, { documents: 0, linked: 0 });
  await f.request('save', { kind: 'memory', title: 'Unconfirmed proposal', content: 'Candidate content.', status: 'draft' });
  const linked = await f.request('remember', { kind: 'document', status: 'confirmed', category: 'rules', title: 'Retention',
    content: 'Keep invoices for 36 days.', summary: 'Invoice retention is 36 days.', readWhen: 'When changing invoice retention.', topics: ['Finance'] });
  assert.equal(linked.linked, true);
  assert.equal((await f.request('memoryIndex')).count, 1);
  assert.match((await f.request('memoryIndex')).content, /## Finance/);
  const stored = await fs.readFile(path.join(f.root, MAIN), 'utf8');
  const raw = await fs.readFile(path.join(f.root, linked.document.path), 'utf8');
  await fs.writeFile(path.join(f.root, linked.document.path), raw.replace('36 days', '72 days'));
  const index = await f.request('memoryIndex');
  assert.equal(index.count, 0); assert.equal(index.persisted, false); assert.doesNotMatch(index.content, /Unconfirmed proposal/);
  assert.equal(await fs.readFile(path.join(f.root, MAIN), 'utf8'), stored, 'Reading the index does not modify files');
  await f.request('reindex');
  assert.equal((await f.request('memoryIndex')).persisted, true);
});

test('main memory preserves an existing unrelated file and reports its incomplete derived update', async t => {
  const f = await fixture(t, { documents: 0, linked: 0 });
  const own = await fs.readFile(path.join(f.root, MAIN), 'utf8');
  await fs.writeFile(path.join(f.root, MAIN), '# My own memory\n\nDo not overwrite.\n');
  const saved = await f.request('save', { kind: 'memory', title: 'Collaboration', content: 'Use concise release notes.', status: 'confirmed' });
  assert.equal(saved.mainMemory.persisted, false); assert.equal(saved.mainMemory.error, 'MAIN_MEMORY_FILE_CONFLICT');
  assert.equal(await fs.readFile(path.join(f.root, MAIN), 'utf8'), '# My own memory\n\nDo not overwrite.\n');
  await fs.writeFile(path.join(f.root, MAIN), own.replace('# Project memory', '# Edited by user'));
  const refreshed = await f.request('reindex');
  assert.equal(refreshed.mainMemory.error, 'MAIN_MEMORY_FILE_CONFLICT');
  assert.match(await fs.readFile(path.join(f.root, MAIN), 'utf8'), /Edited by user/);
});

test('main memory write failure remains visible without losing a committed record', async t => {
  const f = await fixture(t, { documents: 0, linked: 0 });
  f.beforeWrite = async name => { if (name === MAIN) throw new Error('DISK_FULL'); };
  const saved = await f.request('save', { kind: 'memory', title: 'Verified rule', content: 'Keep locked dependencies.', status: 'confirmed' });
  assert.equal(saved.mainMemory.persisted, false); assert.equal(saved.mainMemory.error, 'MAIN_MEMORY_UPDATE_FAILED');
  assert.equal((await f.request('read', { id: saved.id, section: 'memory' })).content, 'Keep locked dependencies.');
});

test('main memory routes are bounded, escaped and never truncate a record into a partial rule', () => {
  const { renderMainMemory, MAX_MAIN_MEMORY_BYTES, ownedMainMemory } = require('./memory-main.cjs');
  const rows = Array.from({ length: 1000 }, (_, index) => ({ id:`memory-${index}`, path:`.bone-project-wiki/memory/memory-${index}.md`,
    title:`Topic [${index}](https://example.invalid)`, topics:['Development'], kind:'memory', status:'confirmed',
    revision:'a'.repeat(64), scopePaths:['apps/current'], content:'Actual complete rules stay in the original record.' }));
  const result = renderMainMemory(rows);
  assert.ok(Buffer.byteLength(result.content) <= MAX_MAIN_MEMORY_BYTES); assert.ok(result.omitted > 0);
  assert.equal(result.count + result.omitted, 1000); assert.equal(ownedMainMemory(result.content), true);
  assert.match(result.content, /Topic \\\[0\\\]/); assert.doesNotMatch(result.content, /Actual complete rules/);
  assert.match(result.content, /additional routes exceed/);
});
