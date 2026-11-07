'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { fixture, deferred, core } = require('./tests/operation-fixture.cjs');
const plugin = require('./main.js');
const assessment = { decision:'retain',value:'high',stability:'durable',novelty:'new',reason:'用户明确确认了长期协作偏好。',futureUse:'后续维护记忆时按价值筛选并用中文归纳。',evidence:'用户要求中文标题、理解总结，并排除不重要的记录。' };
const candidate = { kind:'memory',category:'memory',status:'confirmed',title:'记忆收录质量',content:'长期记忆先评估复用价值，使用中文标题和归纳后的正文。',source:'当前用户明确要求',assessment };

test('registered PI tool enforces admission while manual panel saves remain compatible', async t => {
  const f = await fixture(t,{documents:0,linked:0}), tools = new Map(), previous = globalThis.pi;
  globalThis.pi = {...f.api,agent:{registerTool:async tool=>tools.set(tool.name,tool),unregisterTool:async name=>tools.delete(name)},commands:{register:async()=>{},unregister:async()=>{}}};
  await plugin.onLoad(); t.after(async()=>{await plugin.onUnload();globalThis.pi=previous;});
  const execute = input=>tools.get('project_wiki').execute({workspacePath:f.root,...input});
  for (const input of [{action:'save',...candidate},{action:'save',...candidate,origin:'panel'},{action:'remember',kind:'document',title:'未经评估的关联'}]) {
    await assert.rejects(execute(input),/MEMORY_ASSESSMENT_REQUIRED/);
  }
  const admitted = await execute({action:'maintainMemory',...candidate});
  assert.equal(admitted.saved,true); assert.equal(admitted.entry.title,candidate.title);
  assert.equal(admitted.mainMemory.persisted,true);
  await assert.rejects(execute({action:'save',id:admitted.entry.id,content:'绕过类型字段'}),/MEMORY_ASSESSMENT_REQUIRED/);
  const manual = await plugin.onPanelInvoke('wiki',{action:'save',workspacePath:f.root,kind:'memory',category:'memory',status:'confirmed',title:'Manual memory',content:'Manual editing remains available.'});
  assert.equal(manual.title,'Manual memory');
  const original = await execute({action:'read',id:admitted.entry.id,section:'memory'});
  assert.equal(original.content,candidate.content);
});

test('queued Agent and panel requests retain their own trusted origin', async t => {
  const f = await fixture(t,{documents:0,linked:0}), held=deferred(), release=deferred();
  f.beforeWrite = async name=>{if(name.includes('/knowledge/')&&name.endsWith('.md')){held.resolve();await release.promise;}};
  const first = f.request('save',{kind:'document',title:'Held document',content:'Wait at an external write boundary.'});
  await held.promise;
  const agent = f.service.requestFromAgent({action:'save',workspacePath:f.root,...candidate});
  const panel = f.request('save',{kind:'memory',category:'memory',status:'confirmed',title:'Manual queued',content:'The panel owns this explicit edit.'});
  const rejected = assert.rejects(agent,/MEMORY_ASSESSMENT_REQUIRED/);
  release.resolve(); await first; await rejected;
  assert.equal((await panel).title,'Manual queued');
  assert.equal((await f.request('snapshot')).sections.memory.entries.length,1);
});

test('Agent skip admission creates no library, main file or record', async t => {
  const f = await fixture(t,{documents:0,linked:0});
  await fs.rm(path.join(f.root,core.ROOT),{recursive:true,force:true}); f.reset();
  for(const patch of [{decision:'skip'},{value:'low'},{stability:'temporary'},{novelty:'duplicate'}]) {
    const result = await f.service.requestFromAgent({action:'maintainMemory',workspacePath:f.root,assessment:{...assessment,...patch}});
    assert.equal(result.saved,false); assert.equal(result.accepted,false);
  }
  assert.deepEqual(f.events,[]); assert.deepEqual(await fs.readdir(f.root),[]);
});
