'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixture, core } = require('./tests/operation-fixture.cjs');
const { assessMemory, maintainMemory, requiresMemoryAssessment } = require('./memory-admission.cjs');

const evaluation = patch => ({
  decision: 'retain', value: 'high', stability: 'durable', novelty: 'new',
  reason: '用户明确确认了可复用的项目依赖管理约定。',
  futureUse: '下次安装项目依赖或修改工作区脚本时应用此约定。',
  evidence: '当前用户明确要求：本项目统一使用 pnpm，保留现有锁文件。',
  ...patch,
});
const candidate = (f, patch = {}) => ({
  workspacePath: f?.root, kind: 'memory', category: 'memory', status: 'confirmed',
  title: '项目依赖管理约定', content: '项目统一使用 pnpm 管理依赖，并保留现有锁文件。',
  source: '当前用户确认的项目依赖管理要求', assessment: evaluation(), ...patch,
});
const document = (f, patch = {}) => candidate(f, {
  kind: 'document', category: 'rules', title: 'Workspace dependency policy',
  memoryTitle: '项目依赖管理约定',
  content: '# Workspace dependency policy\n\nUse pnpm for dependencies. Keep the existing lockfile.\n'.repeat(25),
  summary: '项目统一使用 pnpm 管理依赖，并保留现有锁文件。',
  readWhen: '安装依赖或调整工作区脚本时读取完整规范', ...patch,
});
async function emptyFixture(t) {
  return fixture(t, { documents: 0, linked: 0 });
}
async function uninitializedFixture(t) {
  const f = await emptyFixture(t);
  // Remove only this test's owned library, including init's generated main file.
  await fs.rm(path.join(f.root, core.ROOT), { recursive: true, force: true });
  f.reset();
  return f;
}

for (const [patch, reasonCode] of [
  [{ decision: 'skip', reason: '当前任务没有需要长期保留的事实。' }, 'assessment_skip'],
  [{ value: 'low' }, 'low_value'],
  [{ stability: 'temporary' }, 'temporary'],
  [{ novelty: 'duplicate' }, 'duplicate'],
]) {
  test(`${reasonCode} performs no library I/O or initialization on an empty project`, async t => {
    const f = await uninitializedFixture(t);
    const result = await maintainMemory(f.service, { workspacePath: f.root, assessment: patch.decision === 'skip' ? patch : evaluation(patch) });
    assert.equal(result.accepted, false);
    assert.equal(result.saved, false);
    assert.equal(result.decision, 'skip');
    assert.equal(result.reasonCode, reasonCode);
    assert.equal(typeof result.explanation, 'string');
    assert.deepEqual(f.events, []);
    assert.deepEqual(await fs.readdir(f.root), [], 'A skipped candidate cannot create the main memory file or library');
  });
}

test('missing assessment is rejected before accessing the library', async t => {
  const f = await uninitializedFixture(t);
  const input = candidate(f); delete input.assessment;
  await assert.rejects(maintainMemory(f.service, input), /^Error: MEMORY_ASSESSMENT_REQUIRED$/);
  assert.deepEqual(f.events, []);
  assert.deepEqual(await fs.readdir(f.root), []);
});

test('strict assessment rejects malformed values, unknown fields, empty fields and exceeded bounds', () => {
  const malformed = [null, [], 'retain', 4, {}, { reason: '理由' }, { decision: 'retain' },
    evaluation({ verified: true }), evaluation({ decision: 'accept' }), evaluation({ value: 'core' }),
    evaluation({ stability: 'forever' }), evaluation({ novelty: 'changed' }), evaluation({ reason: 1 }),
    evaluation({ reason: ' ' }), evaluation({ reason: '中'.repeat(401) }),
    evaluation({ futureUse: '' }), evaluation({ futureUse: '中'.repeat(401) }),
    evaluation({ evidence: [] }), evaluation({ evidence: '中'.repeat(1001) }),
    { decision: 'skip', reason: '无需保存', value: 'invalid' },
  ];
  for (const assessment of malformed) {
    assert.throws(() => assessMemory(candidate(null, { assessment })), /^Error: INVALID_MEMORY_ASSESSMENT$/);
  }
  for (const key of ['value', 'stability', 'novelty', 'futureUse', 'evidence']) {
    const assessment = evaluation(); delete assessment[key];
    assert.throws(() => assessMemory(candidate(null, { assessment })), /^Error: INVALID_MEMORY_ASSESSMENT$/);
  }
});

test('assessment accepts its exact text bounds without returning evidence or claiming host verification', () => {
  const input = candidate(null, { assessment: evaluation({ reason: '中'.repeat(400), futureUse: '用'.repeat(400), evidence: '据'.repeat(1000) }) });
  const result = assessMemory(input);
  assert.equal(result.accepted, true);
  assert.equal(result.assessment.reason.length, 400);
  assert.equal(result.assessment.futureUse.length, 400);
  assert.equal(result.assessment.source, 'current-agent');
  assert.equal(result.assessment.independentlyVerified, false);
  assert.equal(Object.hasOwn(result.assessment, 'evidence'), false);
  assert.doesNotMatch(JSON.stringify(result), /据/);
});

test('eligible retains require Chinese titles and short Chinese facts before I/O', async t => {
  const f = await uninitializedFixture(t);
  for (const patch of [{ title: 'Workspace tooling' }, { title: '' }, { title: '中'.repeat(201) }]) {
    await assert.rejects(maintainMemory(f.service, candidate(f, patch)), /MEMORY_CHINESE_TITLE_REQUIRED/);
  }
  for (const patch of [{ content: 'Use pnpm for dependencies.' }, { content: '' }, { content: '中'.repeat(801) }]) {
    await assert.rejects(maintainMemory(f.service, candidate(f, patch)), /MEMORY_CHINESE_SUMMARY_REQUIRED/);
  }
  assert.deepEqual(f.events, []);
  assert.deepEqual(await fs.readdir(f.root), []);
});

test('unconfirmed candidates and unsupported kinds are refused before I/O', async t => {
  const f = await uninitializedFixture(t);
  for (const status of [undefined, 'draft', 'archived']) {
    await assert.rejects(maintainMemory(f.service, candidate(f, { status })), /CONFIRMED_MEMORY_REQUIRED/);
  }
  await assert.rejects(maintainMemory(f.service, document(f, { status: 'draft' })), /CONFIRMED_DOCUMENT_REQUIRED/);
  await assert.rejects(maintainMemory(f.service, candidate(f, { kind: 'handoff' })), /INVALID_MEMORY_KIND/);
  assert.deepEqual(f.events, []);
});

test('retains require provenance and reject exact placeholder future uses without semantic scoring', async t => {
  const f = await uninitializedFixture(t);
  for (const source of [undefined, '', ' ']) {
    await assert.rejects(maintainMemory(f.service, candidate(f, { source })), /MEMORY_SOURCE_REQUIRED/);
  }
  for (const futureUse of ['以后有用', '供以后参考', 'for future use', ' For future reference. ', 'useful later']) {
    await assert.rejects(maintainMemory(f.service, candidate(f, { assessment: evaluation({ futureUse }) })), /INVALID_MEMORY_ASSESSMENT/);
  }
  assert.throws(() => assessMemory(candidate(null, { assessment: evaluation({ evidence: '供以后参考' }) })), /INVALID_MEMORY_ASSESSMENT/);
  assert.equal(assessMemory(candidate(null, { assessment: evaluation({ futureUse: '处理付款退款时参考用户确认的金额上限。' }) })).accepted, true);
  assert.deepEqual(f.events, []);
});

test('request-only candidate prose is not admitted as a summarized fact', () => {
  assert.throws(() => assessMemory(candidate(null, { content: '将我制作插件过程记录记忆' })), /INVALID_MEMORY_SUMMARY/);
});

test('existing scope and importance helpers remain authoritative before I/O', async t => {
  const f = await uninitializedFixture(t);
  await assert.rejects(maintainMemory(f.service, candidate(f, { scopePaths: ['../elsewhere'] })), /INVALID_MEMORY_SCOPE/);
  await assert.rejects(maintainMemory(f.service, candidate(f, { importance: 'high' })), /INVALID_MEMORY_IMPORTANCE/);
  assert.deepEqual(f.events, []);
});

test('user path: retain a durable Chinese fact, read it and retrieve it as project context', async t => {
  const f = await emptyFixture(t);
  const result = await maintainMemory(f.service, candidate(f, { importance: 'core', scopePaths: ['packages/app'] }));
  assert.equal(result.accepted, true); assert.equal(result.saved, true); assert.equal(result.decision, 'retain');
  assert.equal(result.entry.title, '项目依赖管理约定');
  assert.equal(result.entry.content, candidate(f).content);
  assert.equal(result.entry.importance, 'core'); assert.deepEqual(result.entry.scopePaths, ['packages/app']);
  assert.equal(result.assessment.source, 'current-agent'); assert.equal(result.assessment.independentlyVerified, false);
  const read = await f.request('read', { id: result.entry.id, section: 'memory' });
  assert.equal(read.content, result.entry.content);
  assert.equal((await f.request('snapshot')).sections.memory.entries.length, 1);
  assert.match((await f.request('context', { query: '项目依赖管理', paths: ['packages/app/scripts'] })).text, /项目统一使用 pnpm/);
  const raw = await fs.readFile(path.join(f.root, read.path), 'utf8');
  assert.doesNotMatch(raw, /assessment|futureUse|evidence|independentlyVerified|用户明确要求/);
});

test('normalized exact duplicate facts in the same scope are ignored', async t => {
  const f = await emptyFixture(t);
  const first = await maintainMemory(f.service, candidate(f, { scopePaths: ['packages/app', 'docs'] }));
  f.reset();
  const duplicate = await maintainMemory(f.service, candidate(f, {
    title: '依赖管理补充', content: ' 项目统一使用  PNPM 管理依赖，并保留现有锁文件。 ', scopePaths: ['docs', 'packages/app', 'docs'],
  }));
  assert.equal(duplicate.saved, false); assert.equal(duplicate.accepted, false); assert.equal(duplicate.reasonCode, 'duplicate');
  assert.equal(f.writes.filter(name => name.endsWith('.md')).length, 0);
  const entries = (await f.request('snapshot')).sections.memory.entries;
  assert.equal(entries.length, 1); assert.equal(entries[0].id, first.entry.id);
});

test('same fact in different scopes remains distinct and draft or unusable entries do not deduplicate', async t => {
  const f = await emptyFixture(t);
  await maintainMemory(f.service, candidate(f, { scopePaths: ['packages/a'] }));
  const second = await maintainMemory(f.service, candidate(f, { scopePaths: ['packages/b'] }));
  assert.equal(second.saved, true);
  await f.put({ ...candidate(f), title: '待确认的依赖规范', status: 'draft' });
  const project = await maintainMemory(f.service, candidate(f));
  assert.equal(project.saved, true);
  assert.equal((await f.request('snapshot')).sections.memory.entries.length, 4);
});

test('update assessment requires a stable selector and expected revision before I/O', async t => {
  const f = await uninitializedFixture(t);
  for (const patch of [{}, { id: 'existing' }, { expectedRevision: 'a'.repeat(64) }, { id: 'existing', expectedRevision: '' }]) {
    await assert.rejects(maintainMemory(f.service, candidate(f, { ...patch, assessment: evaluation({ novelty: 'update' }) })), /MEMORY_UPDATE_REVISION_REQUIRED/);
  }
  assert.deepEqual(f.events, []);
});

test('real same-theme updates preserve stable memory ID and reject stale revisions', async t => {
  const f = await emptyFixture(t);
  const first = await maintainMemory(f.service, candidate(f, { scopePaths: ['packages/app'], importance: 'core' }));
  const changed = candidate(f, { id: first.entry.id, expectedRevision: first.entry.revision,
    title: '工作区依赖管理约定', content: '项目统一使用 pnpm，保留锁文件，离线安装使用现有缓存。', assessment: evaluation({ novelty: 'update' }) });
  const second = await maintainMemory(f.service, changed);
  assert.equal(second.entry.id, first.entry.id);
  assert.notEqual(second.entry.revision, first.entry.revision);
  assert.deepEqual(second.entry.scopePaths, ['packages/app']); assert.equal(second.entry.importance, 'core');
  await assert.rejects(maintainMemory(f.service, { ...changed, content: '这是使用过期修订的修改。' }), /REVISION_CONFLICT/);
  const read = await f.request('read', { id: first.entry.id, section: 'memory' });
  assert.equal(read.content, second.entry.content);
  assert.equal((await f.request('snapshot')).sections.memory.entries.length, 1);
});

test('long English source stays intact while its linked memory uses a separate Chinese title and summary', async t => {
  const f = await emptyFixture(t); const input = document(f);
  const result = await maintainMemory(f.service, input);
  assert.equal(result.accepted, true); assert.equal(result.saved, true); assert.equal(result.linked, true);
  assert.equal(result.document.title, input.title); assert.equal(result.document.content, input.content);
  assert.equal(result.memory.title, input.memoryTitle); assert.equal(result.memory.content, input.summary);
  assert.equal(result.memory.documentLink.state, 'current');
  const reopened = await f.request('read', { recordId: result.document.recordId, section: 'knowledge' });
  assert.equal(reopened.content, input.content);
  assert.equal((await f.request('read', { id: result.memory.id, section: 'memory' })).title, input.memoryTitle);
  assert.equal(result.assessment.independentlyVerified, false);
});

test('English source title requires a Chinese memory title and Chinese summary', async t => {
  const f = await uninitializedFixture(t);
  for (const memoryTitle of [undefined, '', 'Dependency policy']) {
    await assert.rejects(maintainMemory(f.service, document(f, { memoryTitle })), /MEMORY_CHINESE_TITLE_REQUIRED/);
  }
  await assert.rejects(maintainMemory(f.service, document(f, { summary: 'Use pnpm.' })), /MEMORY_CHINESE_SUMMARY_REQUIRED/);
  assert.equal(assessMemory(document(f, { title: '工作区依赖管理规范', memoryTitle: undefined })).accepted, true);
  assert.deepEqual(f.events, []);
});

test('current linked summaries deduplicate but stale linked sources cannot suppress a new fact', async t => {
  const f = await emptyFixture(t);
  const linked = await maintainMemory(f.service, document(f));
  assert.equal((await maintainMemory(f.service, candidate(f))).reasonCode, 'duplicate');
  await f.request('save', { ...linked.document, content: 'The dependency policy has changed.', expectedRevision: linked.document.revision });
  const fresh = await maintainMemory(f.service, candidate(f));
  assert.equal(fresh.saved, true);
  assert.equal((await f.request('snapshot')).sections.memory.entries.length, 2);
});

test('document updates preserve source and linked memory identities through existing revision checks', async t => {
  const f = await emptyFixture(t);
  const first = await maintainMemory(f.service, document(f));
  const patch = document(f, { recordId: first.document.recordId, expectedRevision: first.document.revision,
    content: 'Keep pnpm and its lockfile. Prefer offline dependency installation.',
    summary: '项目使用 pnpm 并保留锁文件，安装依赖优先使用离线缓存。', assessment: evaluation({ novelty: 'update' }) });
  const next = await maintainMemory(f.service, patch);
  assert.equal(next.document.recordId, first.document.recordId); assert.equal(next.memory.id, first.memory.id); assert.equal(next.linked, true);
  await assert.rejects(maintainMemory(f.service, patch), /REVISION_CONFLICT/);
  assert.equal((await f.request('snapshot')).sections.knowledge.entries.length, 1);
});

test('a failed memory link remains explicit partial success with the full document saved', async t => {
  const f = await emptyFixture(t);
  f.beforeWrite = async name => {
    if (name.startsWith(`${core.ROOT}/memory/`) && name.endsWith('.md')) throw new Error('TEST_LINK_WRITE_FAILED');
  };
  const input = document(f); const result = await maintainMemory(f.service, input);
  assert.equal(result.accepted, true); assert.equal(result.saved, true); assert.equal(result.linked, false); assert.equal(result.memory, null);
  assert.match(result.linkError, /TEST_LINK_WRITE_FAILED/);
  assert.equal((await f.request('read', { recordId: result.document.recordId, section: 'knowledge' })).content, input.content);
});

test('credentials and private absolute paths in candidate or assessment are never saved or echoed', async t => {
  const f = await uninitializedFixture(t);
  const patches = [
    { content: '项目 API key: admission-private-credential' },
    { title: '私钥使用约定' },
    { source: 'Read /Users/example/private/rules' },
    { topics: ['password admission-private-credential'] },
    { assessment: evaluation({ evidence: 'api_key=admission-private-credential' }) },
    { assessment: evaluation({ reason: 'Use /home/example/private/rules' }) },
    { assessment: evaluation({ futureUse: '保存密码 admission-private-credential' }) },
  ];
  for (const patch of patches) {
    const result = await maintainMemory(f.service, candidate(f, patch));
    assert.equal(result.accepted, false); assert.equal(result.saved, false); assert.equal(result.reasonCode, 'sensitive');
    assert.doesNotMatch(JSON.stringify(result), /admission-private-credential|\/Users\/example|\/home\/example/);
  }
  const source = await maintainMemory(f.service, document(f, { content: 'Original source password=admission-private-credential' }));
  assert.equal(source.reasonCode, 'sensitive');
  assert.deepEqual(f.events, []); assert.deepEqual(await fs.readdir(f.root), []);
});

test('sensitive skip reasons are sanitized and assessment evidence is never part of returned summaries', () => {
  const result = assessMemory({ assessment: { decision: 'skip', reason: 'password=admission-private-credential', evidence: 'private_key=admission-private-credential' } });
  assert.equal(result.saved, false);
  assert.doesNotMatch(JSON.stringify(result), /admission-private-credential|private_key|password=/);
  assert.equal(Object.hasOwn(result.assessment, 'evidence'), false);
});

test('only direct remember and memory-targeting save require admission at the trusted agent boundary', () => {
  for (const input of [{ action: 'remember' }, { action: 'save', kind: 'memory' }, { action: 'save', category: 'memory' }, { action: 'save', section: 'memory' },
    { action: 'save', section: 'knowledge', kind: 'memory' }]) {
    assert.equal(requiresMemoryAssessment(input), true);
  }
  for (const input of [undefined, {}, { action: 'maintainMemory', kind: 'memory' }, { action: 'read', kind: 'memory' }, { action: 'save', kind: 'document', category: 'rules' },
    { action: 'save', section: 'knowledge' }, { action: 'snapshot' }]) {
    assert.equal(requiresMemoryAssessment(input), false);
  }
});

test('normal value remains eligible without promoting importance to a core rule', async t => {
  const f = await emptyFixture(t);
  const result = await maintainMemory(f.service, candidate(f, { assessment: evaluation({ value: 'normal' }) }));
  assert.equal(result.saved, true); assert.equal(result.assessment.value, 'normal');
  assert.notEqual(result.entry.importance, 'core');
});

test('the admitted candidate is captured before asynchronous duplicate reads', async t => {
  const f = await emptyFixture(t);
  const input = candidate(f, { tags: ['tooling'], scopePaths: ['packages/app'] });
  f.beforeList = async () => {
    f.beforeList = null;
    input.source = 'password=admission-private-credential';
    input.tags.push('password=admission-private-credential');
    input.scopePaths.push('packages/unassessed');
    input.content = '这是等待期间替换的未评估内容。';
  };
  const result = await maintainMemory(f.service, input);
  assert.equal(result.entry.content, candidate(f).content);
  assert.deepEqual(result.entry.scopePaths, ['packages/app']);
  assert.deepEqual(result.entry.tags, ['tooling']);
  assert.doesNotMatch(await fs.readFile(path.join(f.root, result.entry.path), 'utf8'), /admission-private-credential/);
});

test('admitted document updates replace legacy English memory titles when memoryTitle is omitted', async t => {
  const f = await emptyFixture(t);
  const old = await f.request('remember', {kind:'document',category:'rules',status:'confirmed',title:'Legacy source',content:'Use pnpm. Keep the lockfile.',summary:'Use pnpm and keep the lockfile.',readWhen:'When changing dependencies.',source:'Manual user record'});
  const result = await f.request('maintainMemory', {kind:'document',category:'rules',status:'confirmed',recordId:old.document.recordId,expectedRevision:old.document.revision,
    title:'项目依赖规范',content:old.document.content,summary:'项目使用 pnpm 并保留锁文件。',readWhen:'调整依赖时读取原文。',source:'当前用户确认依赖管理规则',assessment:evaluation({novelty:'update'})});
  assert.equal(result.linked,true); assert.equal(result.memory.id,old.memory.id);
  assert.equal(result.memory.title,'项目依赖规范');
});
