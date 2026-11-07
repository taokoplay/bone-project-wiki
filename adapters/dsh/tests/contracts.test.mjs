import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { fixture } from './fixture.mjs';
import { validateRequest } from '../host.mjs';
import { invocation, TYPERT } from '../remote-contract.mjs';

const built = process.env.BONE_DSH_BUILD;
if (!built) throw new Error('Set BONE_DSH_BUILD to the prebuilt DSH package directory.');
const { toolDefinition } = await import(pathToFileURL(`${built}/lib/index.js`));

test('built DSH tool executes the project user path with canonical JSON output', async t => {
  const f = await fixture(t), definition = toolDefinition(f.host);
  const execute = input => definition.execute({workspacePath:f.a.session.header.cwd,...input}, { agent:f.a, signal:new AbortController().signal });
  const initial = JSON.parse(await execute({ action: 'snapshot' }));
  assert.equal(initial.workspacePath, f.a.session.header.cwd);
  await execute({ action: 'init', workspacePath: initial.workspacePath });
  const saved = JSON.parse(await execute({ action: 'save', workspacePath: initial.workspacePath, title: 'Tool path', content: 'Tool verified body' }));
  const read = JSON.parse(await execute({ action: 'read', workspacePath: initial.workspacePath, id: saved.id }));
  assert.equal(read.content, 'Tool verified body');
  assert.deepEqual(definition.output.render({}, JSON.stringify(read)), [{ type: 'text', text: JSON.stringify(read) }]);
  await assert.rejects(execute({ action: 'save', workspacePath: initial.workspacePath, kind: 'memory', title: 'Too long', content: 'one fact', summary: 'x'.repeat(801) }), /INVALID_REQUEST/);
  await assert.rejects(execute({ action: 'snapshot', forgedSession: 'B' }), /INVALID_REQUEST/);
  await assert.rejects(execute({action:'save',kind:'memory',category:'memory',title:'直接记忆',content:'不可绕过评估。'}), /MEMORY_ASSESSMENT_REQUIRED/);
  await assert.rejects(execute({action:'remember',kind:'document',title:'直接关联'}), /MEMORY_ASSESSMENT_REQUIRED/);
  await assert.rejects(execute({action:'save',origin:'panel',kind:'memory'}), /INVALID_REQUEST/);
  const assessment = {decision:'retain',value:'high',stability:'durable',novelty:'new',reason:'用户明确确认项目规范。',futureUse:'调整项目依赖时遵循 pnpm 与锁文件规则。',evidence:'用户要求项目使用 pnpm 并保留锁文件。'};
  const skipped = JSON.parse(await execute({action:'maintainMemory',assessment:{...assessment,value:'low'}}));
  assert.equal(skipped.saved,false);
  const admitted = JSON.parse(await execute({action:'maintainMemory',kind:'memory',category:'memory',status:'confirmed',title:'依赖管理约定',content:'项目依赖统一使用 pnpm，保留锁文件。',source:'当前用户确认',assessment}));
  assert.equal(admitted.saved,true); assert.equal(admitted.entry.title,'依赖管理约定');
  await assert.rejects(execute({action:'save',id:admitted.entry.id,content:'绕过类型字段'}), /MEMORY_ASSESSMENT_REQUIRED/);
  const manual = await f.host.invoke(f.a,'wiki',{action:'save',workspacePath:f.a.session.header.cwd,kind:'memory',category:'memory',status:'confirmed',title:'Manual note',content:'The panel retains explicit manual editing.'});
  assert.equal(manual.title,'Manual note');
});

test('UI request boundary rejects types and unknown fields before service dispatch', () => {
  for (const input of [{ action: 'snapshot', content: {} }, { action: 'snapshot', scopePaths: [1] }, { action: 'snapshot', paths: Array(17).fill('src') }, { action: 'save', files: [{ path: 'x', extra: true }] }, { action: 'snapshot', sessionId: 'other' }]) {
    assert.throws(() => validateRequest('wiki', input), /INVALID_REQUEST/);
  }
  assert.doesNotThrow(() => validateRequest('wiki', { action: 'deleteCategory', workspacePath: '/project', category: 'empty' }));
  assert.throws(() => validateRequest('wiki.save', { action: 'delete' }), /UNKNOWN_ACTION/);
});

test('host and Client share strict versioned Remote descriptors', () => {
  assert.equal(TYPERT.invocations[0], invocation);
  assert.equal(invocation.parameters[0].source, 'lookup');
  assert.equal(invocation.parameters[0].lookup, 'agent');
  assert.equal(invocation.parameters[0].wire, 'agentId');
  assert.equal(invocation.cancellation.parameter, 'signal');
  assert.throws(() => invocation.parameters[1].codec.create().parse({}), /INVALID_WIKI_ARGUMENT/);
});
