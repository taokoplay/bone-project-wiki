import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildOptions, fixture, toolchain, skip, root, panel, deferred, waitForSaved, assertHostIntact, assertInsideOwnedRoot } from './tests/panel-fixture.mjs';

const browserTest = (name, run) => test(name, { skip, timeout: 45000 }, run);

browserTest('native registration retains session routing and external React with the original panel factory', async () => {
  const { esbuild, require } = toolchain();
  const built = await esbuild.build({ ...await buildOptions(), entryPoints: [path.join(root, 'adapters/dsh/client/index.mjs')],
    format: 'cjs', alias: {}, external: ['react'], metafile: true });
  assert.ok(built.metafile.outputs[Object.keys(built.metafile.outputs)[0]].imports.some(row => row.path === 'react' && row.external));
  const module = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(require, module, module.exports);
  const effects = [], entries = [], definitions = [], dictionaries = [], calls = [];
  let disposed = 0;
  const ctx = {
    effect: work => { const cleanup = work(); effects.push(cleanup); return cleanup; },
    locale: { register: (...args) => { dictionaries.push(args); return () => { disposed++; }; }, bind: () => key => key },
    sidebarRightTabs: { register: definition => { definitions.push(definition); return () => { disposed++; }; } },
    slots: { inject: (owner, work) => work(), register: (options, component) => { entries.push({ options, component }); return () => { disposed++; }; } },
    remote: { boneWiki: { invoke: async (...args) => { calls.push(args); return { ok: true, value: '{"initialized":false}' }; } } },
  };
  module.exports.applyUI(ctx);
  assert.equal(definitions[0].id, '@bone/dsh-project-wiki'); assert.equal(definitions[0].kind, 'bone-project-wiki');
  assert.equal(definitions[0].keepMounted, true); assert.equal(definitions[0].guide.length, 1);
  assert.deepEqual(dictionaries.map(row => [row[0], row[1]]), [['boneProjectWiki', 'en'], ['boneProjectWiki', 'zh']]);
  assert.deepEqual(entries.map(entry => entry.options.name), ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title', 'conversation.view']);
  assert.equal(entries[0].component, module.exports.WikiSidebarPage); assert.equal(entries[2].component, module.exports.WikiPage);
  const body = entries[0].options;
  assert.equal(body.key, '@bone/dsh-project-wiki'); assert.equal(body.locale, 'boneProjectWiki');
  await body.inject('session-a').invoke('wiki', { action: 'snapshot' });
  await body.inject('session-b').invoke('wiki', { action: 'snapshot' });
  assert.deepEqual(calls.map(call => call[0]), ['session-a', 'session-b']);
  for (const cleanup of effects.reverse()) cleanup();
  assert.equal(disposed, 6);
});

browserTest('original two-tab panel uses running snapshot versions and the canonical PI stylesheet', async t => {
  const f = await fixture(t); await f.open();
  const a = panel(f.page, 'a'), b = panel(f.page, 'b');
  const running = await f.projects.a.request('snapshot');
  assert.match(running.versionInfo.knowledge, /^\d+\.\d+\.\d+$/); assert.equal(running.versionInfo.client, 'PI-Desktop');
  assert.equal(await a.locator('.plugin-version').innerText(), `v${running.versionInfo.knowledge}`);
  assert.equal(await b.locator('.plugin-version').innerText(), 'v0.2.0');
  assert.ok((await b.locator('.plugin-version').getAttribute('aria-label')).endsWith('v0.2.0'));
  assert.ok((await a.locator('.plugin-version').getAttribute('aria-label')).endsWith(`v${running.versionInfo.knowledge}`));
  assert.deepEqual(await a.getByRole('tab').allTextContents(), ['Knowledge base', 'Memory']);
  assert.deepEqual(await b.getByRole('tab').allTextContents(), ['知识库', '记忆']);
  assert.equal(await a.locator('.section-tab').count(), 2); assert.equal(await b.locator('.section-tab').count(), 2);
  assert.equal(await f.page.locator('iframe').count(), 0, 'The panel itself uses native DOM');
  await a.getByRole('button', { name: 'New record', exact: true }).waitFor();
  await a.getByRole('button', { name: 'Refresh', exact: true }).waitFor();
  await a.getByRole('tab', { name: 'Memory', exact: true }).click();
  await a.locator('.memory-overview').waitFor();
  await a.getByRole('tab', { name: 'Knowledge base', exact: true }).click();
  const native = await f.context.newPage(); await native.setViewportSize({ width: 800, height: 740 });
  await native.goto(`${f.url}/native`); await native.locator('.section-tab').first().waitFor();
  for (const selector of ['.identity h1', '.section-tab', '.tree-item-title', '.note-title-input', '.note-content-input']) {
    const typography = node => { const style = getComputedStyle(node); return [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight]; };
    assert.deepEqual(await a.locator(selector).first().evaluate(typography), await native.locator(selector).first().evaluate(typography), `${selector} matches the PI renderer`);
  }
  const adapterWidth = await a.locator('.library').evaluate(node => node.getBoundingClientRect().width);
  const nativeWidth = await native.locator('.library').evaluate(node => node.getBoundingClientRect().width);
  assert.ok(Math.abs(adapterWidth - nativeWidth) <= 1, `Tree widths match: ${adapterWidth} / ${nativeWidth}`);
  assert.equal(await a.locator('.wiki-document').getAttribute('lang'), 'en');
  assert.equal(await b.locator('.wiki-document').getAttribute('lang'), 'zh-CN');
  await assertHostIntact(f.page); f.assertClean();
});

browserTest('typing autosaves through WikiService and preserves the live editor, focus and selection during a delayed write', async t => {
  const f = await fixture(t, { panels: [{ slotId: 'a' }], sessions: ['a'] }); await f.open();
  const a = panel(f.page), project = f.projects.a;
  await a.locator('.btn-new-note').click();
  const title = a.getByRole('textbox', { name: 'Title', exact: true });
  const content = a.getByRole('textbox', { name: 'Content', exact: true });
  const originalTitle = await title.elementHandle(), originalEditor = await content.elementHandle();
  const entered = deferred(), release = deferred(); let held = false;
  project.beforeWrite = async name => { if (name.endsWith('.md') && !held) { held = true; entered.resolve(); await release.promise; } };
  t.after(() => release.resolve());
  await title.fill('Autosaved architecture');
  await content.fill('# Decisions\n\nA **verified** rule.');
  assert.equal(await a.getByRole('button', { name: 'Save record', exact: true }).count(), 0);
  assert.equal(await a.getByRole('button', { name: 'Read mode', exact: true }).count(), 0);
  await entered.promise;
  assert.equal(project.writes.length, 0, 'The first filesystem write is still held');
  await content.focus(); await f.page.keyboard.insertText('\nContinued while saving.');
  const latest = await content.inputValue();
  await content.evaluate(node => node.setSelectionRange(3, 11));
  release.resolve(); await waitForSaved(f.page, 'a', latest);
  assert.equal(await content.evaluate((node, original) => node === original, originalEditor), true);
  assert.equal(await title.evaluate((node, original) => node === original, originalTitle), true);
  assert.deepEqual(await content.evaluate(node => [node.getRootNode().activeElement === node, node.selectionStart, node.selectionEnd, node.value]), [true, 3, 11, latest]);
  assert.equal(await title.inputValue(), 'Autosaved architecture');
  const saved = (await project.request('snapshot')).entries.find(entry => entry.title === 'Autosaved architecture');
  assert.ok(saved, 'Typing alone creates a real record');
  assert.equal((await project.request('read', { id: saved.id, section: 'knowledge' })).content, latest);
  assert.ok(f.requests.some(call => call.channel === 'wiki.save' && call.payload.expectedRevision), 'Continued typing uses the committed revision');
  for (const name of ['Collapse sidebar', 'Expand sidebar']) {
    await a.getByRole('button', { name, exact: true }).click();
    assert.equal(await content.evaluate((node, original) => node === original, originalEditor), true);
    assert.deepEqual(await content.evaluate(node => [node.selectionStart, node.selectionEnd, node.value]), [3, 11, latest]);
  }
  await content.focus(); await f.page.keyboard.insertText('Still editable');
  const afterCollapse = await content.inputValue(); await waitForSaved(f.page, 'a', afterCollapse);
  await a.getByRole('button', { name: 'Read mode', exact: true }).click();
  await a.locator('.note-reader').waitFor();
  assert.equal(await a.locator('.article strong').innerText(), 'verified');
  assert.match(await a.locator('.article').innerText(), /Still editable/);
  await a.getByRole('button', { name: 'Edit record', exact: true }).click();
  assert.equal(await content.inputValue(), afterCollapse);
  await assertHostIntact(f.page); f.assertClean();
});

browserTest('popup and context menus stay inside owned root bounds and disable unsupported host actions', async t => {
  const f = await fixture(t); await f.open();
  for (const [sessionId, more, reveal, remove] of [['a', 'More', 'Reveal in File Manager', 'Delete folder'], ['b', '更多', '打开文件位置', '删除文件夹']]) {
    const host = panel(f.page, sessionId), trigger = host.getByRole('button', { name: more, exact: true });
    await trigger.click(); await assertInsideOwnedRoot(host, host.getByRole('menu')); await trigger.press('Escape');
    const folder = host.locator('.tree-group[data-category="rules"] .tree-folder');
    await folder.click({ button: 'right' });
    await assertInsideOwnedRoot(host, host.locator('.context-menu'));
    assert.equal(await host.getByRole('menuitem', { name: reveal }).isEnabled(), false);
    assert.equal(await host.getByRole('menuitem', { name: remove }).isEnabled(), false);
    await trigger.press('Escape');
    assert.equal(await host.locator('.context-menu').count(), 0);
    await folder.evaluate(node => {
      node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, clientX: 100, clientY: 100 }));
      node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true, key: 'Escape' }));
    });
    assert.equal(await host.locator('.context-menu').count(), 0, 'Immediate Escape closes the current menu');
    const bounds = await host.boundingBox();
    await folder.evaluate((node, bounds) => node.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, composed: true, clientX: bounds.x + bounds.width - 2, clientY: bounds.y + bounds.height - 2,
    })), bounds);
    await assertInsideOwnedRoot(host, host.locator('.context-menu'));
    await trigger.press('Escape');
  }
  const a = panel(f.page, 'a');
  await a.getByRole('button', { name: 'Project A original', exact: true }).click({ button: 'right' });
  assert.equal(await a.getByRole('menuitem', { name: 'Reveal in File Manager' }).isEnabled(), false);
  await a.getByRole('menuitem', { name: 'Move to…' }).hover();
  await a.locator('.context-menu').nth(1).waitFor();
  for (const surface of await a.locator('.context-menu').all()) await assertInsideOwnedRoot(a, surface);
  await a.getByRole('button', { name: 'More', exact: true }).press('Escape');
  await assertHostIntact(f.page); f.assertClean();
});

browserTest('two projects keep locale, drafts, menus, scoped events and host mutation locks independent', async t => {
  const f = await fixture(t); await f.open();
  const a = panel(f.page, 'a'), b = panel(f.page, 'b');
  await a.getByRole('button', { name: 'More', exact: true }).click();
  await assertInsideOwnedRoot(a, a.getByRole('menu'));
  await b.getByRole('button', { name: '更多', exact: true }).click();
  assert.equal(await a.getByRole('menu').count(), 0, 'Clicking B dismisses the menu outside A');
  assert.equal(await b.getByRole('menu').count(), 1);
  await assertInsideOwnedRoot(b, b.getByRole('menu'));
  await b.getByRole('menu').press('Escape');
  assert.equal(await b.getByRole('menu').count(), 0); assert.equal(await a.getByRole('menu').count(), 0);
  await b.locator('.btn-new-note').click();
  await b.getByRole('textbox', { name: '标题', exact: true }).fill('只属于项目 B');
  const bContent = b.getByRole('textbox', { name: '内容', exact: true }); await bContent.fill('项目 B 的独立正文。');
  await waitForSaved(f.page, 'b', '项目 B 的独立正文。');
  const bEditor = await bContent.elementHandle();
  const deletion = f.hold('a', call => call.payload.action === 'delete');
  f.page.once('dialog', dialog => dialog.accept());
  await a.getByRole('button', { name: 'Project A original', exact: true }).click({ button: 'right' });
  await a.getByRole('menuitem', { name: 'Delete' }).click(); await deletion.entered.promise;
  assert.equal(await a.locator('#app').getAttribute('aria-busy'), 'true');
  assert.equal(await b.locator('form.note-editor').evaluate(node => node.inert), false);
  assert.equal(await bContent.isEditable(), true);
  await assertHostIntact(f.page);
  await bContent.focus(); await f.page.keyboard.insertText('继续输入。');
  const bLatest = await bContent.inputValue(); await waitForSaved(f.page, 'b', bLatest);
  assert.equal(await bContent.evaluate((node, original) => node === original, bEditor), true);
  await f.page.evaluate(() => { window.fixture.visible('b', false); window.fixture.visible('b', true); });
  assert.equal(await bContent.evaluate((node, original) => node === original, bEditor), true);
  await b.locator('#app').evaluate(node => {
    const dataTransfer = new DataTransfer(); dataTransfer.items.add(new File(['Demo data'], 'only-b.txt'));
    node.dispatchEvent(new DragEvent('dragenter', { bubbles: true, composed: true, dataTransfer }));
  });
  assert.equal(await b.locator('.drop-overlay.active').count(), 1);
  assert.equal(await a.locator('.drop-overlay.active').count(), 0);
  await b.locator('#app').evaluate(node => node.dispatchEvent(new DragEvent('dragleave', { bubbles: true, composed: true })));
  assert.equal(await b.locator('.drop-overlay.active').count(), 0);
  deletion.release.resolve();
  await f.page.waitForFunction(() => document.querySelector('[data-session="a"]').shadowRoot.querySelector('#app').getAttribute('aria-busy') === 'false');
  assert.equal((await f.projects.a.request('snapshot')).entries.some(entry => entry.title === '只属于项目 B'), false);
  const bSaved = (await f.projects.b.request('snapshot')).entries.find(entry => entry.title === '只属于项目 B');
  assert.equal((await f.projects.b.request('read', { id: bSaved.id, section: 'knowledge' })).content, bLatest);
  assert.equal(await a.getByRole('tab', { name: 'Knowledge base', exact: true }).count(), 1);
  assert.equal(await b.getByRole('tab', { name: '知识库', exact: true }).count(), 1);
  await assertHostIntact(f.page); f.assertClean();
});

browserTest('abort and unmount cancel only the owned work, remove overlays and stop pending autosave timers', async t => {
  const f = await fixture(t); await f.open();
  const { page } = f, a = panel(page, 'a'), b = panel(page, 'b');
  await page.clock.install({ time: new Date('2025-01-02T00:00:00Z') });
  await page.clock.pauseAt(new Date('2025-01-02T00:00:01Z'));
  const read = f.hold('a', call => call.payload.action === 'read');
  await a.getByRole('button', { name: 'Project A original', exact: true }).click(); await read.entered.promise;
  await a.locator('.tree-group[data-category="rules"] .tree-folder').click({ button: 'right' });
  await b.getByRole('button', { name: '更多', exact: true }).click();
  await page.evaluate(() => window.fixture.abort('a'));
  await page.waitForFunction(() => window.fixture.detachedHosts.get('a').shadowRoot.childNodes.length === 0);
  await page.waitForFunction(() => window.fixture.calls.some(call => call.sessionId === 'a' && call.payload.action === 'read' && call.aborted && call.settled));
  assert.equal(await b.getByRole('menu').count(), 1, 'Aborting A preserves B’s overlay');
  read.release.resolve();
  await page.evaluate(() => window.fixture.mount('a'));
  await a.locator('.section-tab').first().waitFor();
  await a.locator('.btn-new-note').click();
  await a.getByRole('textbox', { name: 'Title', exact: true }).fill('Must never autosave after close');
  await a.getByRole('textbox', { name: 'Content', exact: true }).fill('Disposed pending draft');
  await a.getByRole('button', { name: 'More', exact: true }).click();
  await page.evaluate(() => window.fixture.close('a'));
  const closedCalls = await page.evaluate(() => window.fixture.calls.filter(call => call.sessionId === 'a').length);
  await page.clock.runFor(2500);
  assert.equal(await page.evaluate(() => window.fixture.detachedHosts.get('a').shadowRoot.childNodes.length), 0);
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.sessionId === 'a').length), closedCalls);
  assert.equal((await f.projects.a.request('snapshot')).entries.some(entry => entry.title === 'Must never autosave after close'), false);
  assert.equal(await b.getByRole('menu').count(), 0, 'Interacting with A dismisses B’s old popup');
  await b.getByRole('button', { name: '更多', exact: true }).click();
  await b.getByRole('menu').press('Escape');
  await b.locator('.btn-new-note').click();
  await b.getByRole('textbox', { name: '标题', exact: true }).fill('另一面板仍可保存');
  await b.getByRole('textbox', { name: '内容', exact: true }).fill('B survives disposal.');
  await page.clock.runFor(351); await waitForSaved(page, 'b', 'B survives disposal.');
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.sessionId === 'b').some(call => call.aborted)), false);
  await assertHostIntact(page); f.assertClean();
});

browserTest('StrictMode remount rejects old project responses without cancelling the other panel', async t => {
  const f = await fixture(t, { panels: [{ slotId: 'a', strict: true }, { slotId: 'b', locale: 'zh-CN', strict: true }], sessions: ['a', 'b', 'c'] });
  await f.open();
  const { page } = f, a = panel(page, 'a'), b = panel(page, 'b');
  const pending = f.hold('a', call => call.payload.action === 'read');
  await a.getByRole('button', { name: 'Project A original', exact: true }).click(); await pending.entered.promise;
  const otherSave = f.hold('b', call => call.channel === 'wiki.save');
  await b.locator('.btn-new-note').click();
  await b.getByRole('textbox', { name: '标题', exact: true }).fill('严格模式 B 草稿');
  await b.getByRole('textbox', { name: '内容', exact: true }).fill('B keeps its own lifetime.');
  const bEditor = await b.locator('.note-content-input').elementHandle();
  await otherSave.entered.promise;
  await page.evaluate(() => window.fixture.mount('a', { sessionId: 'c', locale: 'en', strict: true }));
  const c = panel(page, 'c'); await c.getByRole('button', { name: 'Project C original', exact: true }).waitFor();
  await page.waitForFunction(() => window.fixture.calls.some(call => call.sessionId === 'a' && call.payload.action === 'read' && call.aborted && call.settled));
  pending.release.resolve();
  assert.equal(await c.getByRole('button', { name: 'Project A original', exact: true }).count(), 0);
  assert.equal(await c.locator('.note-content-input').inputValue(), '', 'A project’s editor data does not enter C');
  assert.equal(await b.locator('.note-content-input').evaluate((node, original) => node === original, bEditor), true);
  assert.equal(await page.evaluate(() => window.fixture.calls.some(call => call.sessionId === 'b' && call.channel === 'wiki.save' && call.aborted)), false);
  otherSave.release.resolve();
  await waitForSaved(page, 'b', 'B keeps its own lifetime.');
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.sessionId === 'b' && call.channel === 'wiki.save').some(call => call.aborted)), false);
  await c.locator('.btn-new-note').click();
  await c.getByRole('textbox', { name: 'Title', exact: true }).fill('C after remount');
  await c.getByRole('textbox', { name: 'Content', exact: true }).fill('Only C owns this save.');
  await waitForSaved(page, 'c', 'Only C owns this save.');
  assert.equal((await f.projects.a.request('snapshot')).entries.some(entry => entry.title === 'C after remount'), false);
  assert.equal((await f.projects.c.request('snapshot')).entries.some(entry => entry.title === 'C after remount'), true);
  await assertHostIntact(page); f.assertClean();
});

browserTest('a hidden tab still protects its unsaved memory-summary draft before host reload', async t => {
  const f = await fixture(t); await f.open();
  const a = panel(f.page, 'a');
  await a.getByRole('button', { name: 'Project A original', exact: true }).click();
  await a.locator('.document-memory-editor > summary').click();
  await a.locator('[name="memoryTitle"]').fill('仅标题变化也需保留草稿');
  await f.page.evaluate(() => window.fixture.visible('a', false));
  const dispatch = () => f.page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    return { accepted: window.dispatchEvent(event), prevented: event.defaultPrevented };
  });
  assert.deepEqual(await dispatch(), { accepted: false, prevented: true });
  await f.page.evaluate(() => window.fixture.close('a'));
  assert.deepEqual(await dispatch(), { accepted: true, prevented: false });
  await assertHostIntact(f.page); f.assertClean();
});

browserTest('main memory disclosure reads current generated routes without creating another memory', async t => {
  const f = await fixture(t, { panels: [{ slotId: 'a' }], sessions: ['a'] }); await f.open();
  const a = panel(f.page, 'a');
  const saved = await f.projects.a.request('save', { kind:'memory', category:'memory', status:'confirmed', title:'Collaboration style',
    content:'Prefer concise implementation notes.', topics:['Collaboration'] });
  assert.equal(saved.mainMemory.persisted, true);
  await a.getByRole('tab', { name:'Memory', exact:true }).click();
  const disclosure = a.locator('.mo-main-memory');
  await disclosure.locator('summary').click();
  await a.locator('.mo-main-content').getByText('Collaboration style', { exact:false }).waitFor();
  assert.match(await a.locator('.mo-main-content').innerText(), /Collaboration/);
  assert.doesNotMatch(await a.locator('.mo-main-content').innerText(), /Prefer concise implementation notes/);
  assert.equal(await a.locator('.mo-main-memory').getByText('Main memory file is up to date.', { exact:true }).count(), 1);
  const snapshot = await f.projects.a.request('snapshot');
  assert.equal(snapshot.sections.memory.entries.length, 1); assert.equal(snapshot.sections.memory.corrupted.length, 0);
  const held = f.hold('a', call => call.payload.action === 'memoryIndex');
  await disclosure.locator('summary').click(); await disclosure.locator('summary').click(); await held.entered.promise;
  await a.getByRole('tab', { name:'Knowledge base', exact:true }).click(); held.release.resolve();
  await a.locator('.note-title-input').waitFor();
  assert.equal(await a.locator('.mo-main-content').count(), 0);
  await assertHostIntact(f.page); f.assertClean();
});

browserTest('a Chinese memory title survives source rename, refresh and linking without renaming the source', async t => {
  const f = await fixture(t,{panels:[{slotId:'a'}],sessions:['a']}); await f.open();
  const a=panel(f.page,'a');
  await a.getByRole('button',{name:'Project A original',exact:true}).click();
  await a.locator('.document-memory-editor > summary').click();
  await a.locator('[name="memoryTitle"]').fill('项目协作约定');
  await a.locator('[name="memorySummary"]').fill('项目协作沿用已确认的规范，变更前核验原文。');
  await a.locator('[name="readWhen"]').fill('调整项目协作方式时');
  await a.locator('[name="confirmDocument"]').check();
  await a.getByRole('button',{name:'Confirm and link',exact:true}).click();
  await a.getByText('Document saved and memory linked',{exact:true}).waitFor();
  let snapshot=await f.projects.a.request('snapshot');
  const memory=snapshot.sections.memory.entries.find(row=>row.title==='项目协作约定');
  assert.ok(memory); assert.equal(memory.documentLink.document.title,'Project A original');
  const source=await f.projects.a.request('read',{recordId:memory.documentRef.recordId,section:'knowledge'});
  await f.projects.a.request('save',{...source,title:'Renamed original source',expectedRevision:source.revision});
  await a.getByRole('tab',{name:'Memory',exact:true}).click();
  await a.getByRole('button',{name:'项目协作约定',exact:true}).first().click();
  assert.equal(await a.getByRole('heading',{name:'项目协作约定',exact:true}).textContent(),'项目协作约定');
  snapshot=await f.projects.a.request('snapshot');
  assert.equal(snapshot.sections.memory.entries.find(row=>row.id===memory.id).documentLink.document.title,'Renamed original source');
  await assertHostIntact(f.page); f.assertClean();
});
