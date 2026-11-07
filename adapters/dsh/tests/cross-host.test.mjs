import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixture.mjs';
import { readProjectContextStats, saveAutomaticMemories } from '../../../memory-context.mjs';

test('PI and DSH read each other’s project-owned memory without migration', async t => {
  const f = await fixture(t);
  await f.call(f.a, 'init');
  await f.call(f.a, 'save', { title: 'Invoice retention', kind: 'memory', category: 'memory', status: 'confirmed', content: 'Invoice retention is 36 days.' });
  const pi = await readProjectContextStats(f.a.session.header.cwd, { query: 'invoice retention', explain: true });
  assert.match(pi.text, /Invoice retention is 36 days/);
  assert.equal(await saveAutomaticMemories(f.a.session.header.cwd, [{ title: 'Release policy', content: 'Release approvals require two reviewers.' }]), 1);
  const dsh = await f.call(f.a, 'context', { query: 'release approvals', memoryMode: 'automatic', explain: true });
  assert.match(dsh.text, /Release approvals require two reviewers/);
  assert.equal((await f.call(f.a, 'snapshot')).sections.memory.entries.length, 2);
  assert.equal((await f.call(f.b, 'snapshot')).initialized, false);
});

test('PI verifies DSH document-linked memory and withholds it after source changes', async t => {
  const f = await fixture(t);
  await f.call(f.a, 'init');
  const linked = await f.call(f.a, 'remember', { title: 'Approval policy', category: 'rules', kind: 'document', status: 'confirmed', content: 'Release approvals require two reviewers, including one maintainer.', summary: 'Release approvals require two reviewers.', readWhen: 'When changing release approval rules.' });
  assert.equal(linked.linked, true);
  const before = await readProjectContextStats(f.a.session.header.cwd, { query: 'release approvals', explain: true });
  assert.match(before.text, /Release approvals require two reviewers/);
  await f.call(f.a, 'save', { id: linked.document.id, recordId: linked.document.recordId, expectedRevision: linked.document.revision, title: linked.document.title, category: linked.document.category, status: 'confirmed', content: 'Release approvals require three reviewers.' });
  const after = await readProjectContextStats(f.a.session.header.cwd, { query: 'release approvals', explain: true });
  assert.doesNotMatch(after.text || '', /Release approvals require two reviewers/);
});
