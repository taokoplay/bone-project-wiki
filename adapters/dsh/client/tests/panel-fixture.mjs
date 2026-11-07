import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import operations from '../../../../tests/operation-fixture.cjs';
import { originalPanelPlugin } from '../../../../scripts/dsh-original-panel.mjs';

export const root = fileURLToPath(new URL('../../../../', import.meta.url));
export const toolsRoot = process.env.BONE_WIKI_UI_TEST_MODULE_ROOT;
export const skip = !toolsRoot && 'Set BONE_WIKI_UI_TEST_MODULE_ROOT to an existing React/esbuild/playwright-core toolchain';
export const { deferred } = operations;
let tools, bundles;
export function toolchain() {
  if (!tools) {
    const require = createRequire(path.join(toolsRoot, 'package.json'));
    tools = { require, esbuild: require('esbuild'), chromium: require('playwright-core').chromium };
  }
  return tools;
}
export async function buildOptions() {
  const { esbuild, require } = toolchain();
  return { absWorkingDir: root, bundle: true, write: false, platform: 'browser', format: 'iife',
    alias: { react: require.resolve('react'), 'react-dom/client': require.resolve('react-dom/client') },
    plugins: [await originalPanelPlugin(esbuild, root)], logLevel: 'silent' };
}
async function build() {
  if (!bundles) bundles = (async () => {
    const { esbuild } = toolchain();
    const [panel, native, styles] = await Promise.all([
      esbuild.build({ ...await buildOptions(), entryPoints: ['adapters/dsh/client/tests/browser-fixture.mjs'], define: { 'process.env.NODE_ENV': '"development"' } }),
      esbuild.build({ absWorkingDir: root, entryPoints: ['renderer/app.mjs'], bundle: true, write: false, platform: 'browser', format: 'iife', logLevel: 'silent' }),
      Promise.all(['host-tokens.css', 'styles.css', 'memory-overview.css', 'spreadsheet.css'].map(name => fs.readFile(path.join(root, 'renderer', name), 'utf8'))),
    ]);
    return { panel: panel.outputFiles[0].text, native: native.outputFiles[0].text, styles: styles.join('\n') };
  })();
  return bundles;
}
const hostStyle = `html{font:18px/1.7 Georgia,serif;color-scheme:light}body{margin:0;padding:28px 36px;background:#eef0f4}#host-controls{height:72px;display:flex;gap:12px;align-items:center}#panels{display:flex;gap:28px}.fixture-slot{flex:none;width:800px;height:740px;border:0}#host-controls input{width:160px}#host-controls button{font:inherit}`;
const nativeBridge = `window.pluginBridge={panelActions:true,on(){return ()=>{}},async invoke(channel,payload){if(channel==='app.getLocale')return 'en';if(channel==='app.getAppearance')return {base:'light'};const outer=await(await fetch('/invoke',{method:'POST',body:JSON.stringify({sessionId:'a',channel,payload})})).json();if(!outer.ok)throw Object.assign(new Error(outer.error.message),outer.error);return JSON.parse(outer.value)}};`;

export async function fixture(t, { panels = [{ slotId: 'a', locale: 'en' }, { slotId: 'b', locale: 'zh-CN' }], fakeDsh = ['b'], sessions = ['a', 'b'] } = {}) {
  const built = await build(), projects = {}, requests = [], gates = new Set();
  for (const sessionId of sessions) {
    const project = await operations.fixture(t, { documents: 0, linked: 0 });
    const title = sessionId === 'b' ? '项目 B 原文' : `Project ${sessionId.toUpperCase()} original`;
    project.document = await project.put({ kind: 'document', category: 'rules', status: 'confirmed', title, content: `# ${title}\n\nOriginal **${sessionId.toUpperCase()}** project body.` });
    await project.request('snapshot'); project.reset(); projects[sessionId] = project;
  }
  t.after(() => { for (const gate of gates) gate.release.resolve(); });
  const decorate = (value, sessionId) => {
    const snapshot = value => ({ ...value,
      ...(fakeDsh.includes(sessionId) ? { versionInfo: { ...value.versionInfo, client: 'DSH', adapter: '0.2.0' } } : {}),
      hostCapabilities: { directoryDelete: false, externalOpen: false, reveal: false } });
    return value && typeof value.initialized === 'boolean' ? snapshot(value) : value?.snapshot ? { ...value, snapshot: snapshot(value.snapshot) } : value;
  };
  const html = `<!doctype html><html lang="fr" data-theme="fixture-host"><head><meta charset="utf-8"><title>Demo data · original Wiki panel</title><style>${hostStyle}</style></head><body><div id="host-controls"><form id="host-form"><input name="title" aria-label="Host title" value="Host draft"><input name="content" aria-label="Host content" value="Host content"><button type="button" data-mutation disabled>Host locked action</button></form><form id="host-inert" inert><input value="Host locked draft"></form><button id="host-button">Host action</button></div><div id="panels"></div><script>window.fixtureConfiguration=${JSON.stringify(panels)}</script><script src="/fixture.js"></script></body></html>`;
  const nativeHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Canonical PI renderer fixture</title><style>${built.styles}</style></head><body><div id="app"></div><script>${nativeBridge}</script><script src="/native.js"></script></body></html>`;
  const server = http.createServer(async (request, response) => {
    try {
      if (request.method !== 'POST') {
        if (request.url === '/favicon.ico') { response.writeHead(204); response.end(); return; }
        const asset = request.url === '/fixture.js' ? built.panel : request.url === '/native.js' ? built.native : request.url === '/native' ? nativeHtml : html;
        response.setHeader('content-type', request.url.endsWith('.js') ? 'text/javascript' : 'text/html'); response.end(asset); return;
      }
      assert.equal(request.url, '/invoke');
      let raw = ''; for await (const chunk of request) raw += chunk;
      const { sessionId, channel, payload } = JSON.parse(raw), project = projects[sessionId];
      assert.ok(project, `Unknown fixture session ${sessionId}`);
      assert.ok(['wiki', 'wiki.save', 'wiki.search', 'wiki.search.cancel'].includes(channel), `Non-data channel crossed the host caller: ${channel}`);
      const controller = new AbortController(), call = { sessionId, channel, payload, aborted: false, completed: false };
      requests.push(call);
      response.on('close', () => { if (!response.writableEnded) { call.aborted = true; controller.abort(); } });
      for (const gate of gates) if (!gate.used && gate.sessionId === sessionId && gate.match(call)) {
        gate.used = true; gate.entered.resolve(call); await gate.release.promise;
      }
      if (controller.signal.aborted) return;
      const data = channel === 'wiki.save' ? await project.service.saveAndSnapshot(payload, controller.signal)
        : channel === 'wiki.search' ? await project.service.requestLatestSearch(payload, controller.signal)
          : channel === 'wiki.search.cancel' ? await project.service.cancelLatestSearch(payload)
            : await project.service.request(payload, controller.signal);
      call.completed = true;
      response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ ok: true, value: JSON.stringify(decorate(data, sessionId)) }));
    } catch (error) {
      if (response.destroyed) return;
      response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ ok: false, error: { code: error.code || 'WIKI_ERROR', message: error.message } }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const browser = await toolchain().chromium.launch({ channel: process.env.BONE_WIKI_UI_BROWSER_CHANNEL || 'chrome', headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1760, height: 900 } });
  const page = await context.newPage(); page.setDefaultTimeout(8000);
  const errors = [], external = [], url = `http://127.0.0.1:${server.address().port}`;
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('request', request => { if (!request.url().startsWith(url) && !request.url().startsWith('data:') && !request.url().startsWith('blob:')) external.push(request.url()); });
  return { projects, requests, page, context, url, errors, external,
    async open() {
      await page.goto(url);
      for (const configuration of panels) await panel(page, configuration.sessionId || configuration.slotId).locator('.section-tab').first().waitFor();
    },
    hold(sessionId, match) {
      const gate = { sessionId, match, entered: deferred(), release: deferred(), used: false }; gates.add(gate); return gate;
    },
    assertClean() { assert.deepEqual(errors, [], 'No renderer errors'); assert.deepEqual(external, [], 'No external requests'); },
  };
}
export const panel = (page, sessionId = 'a') => page.locator(`.bone-wiki-original[data-session="${sessionId}"]`);
export async function waitForSaved(page, sessionId, content) {
  await page.waitForFunction(({ sessionId, content }) => window.fixture.calls.some(call => call.sessionId === sessionId && call.channel === 'wiki.save' && call.payload.content === content && call.settled && !call.aborted), { sessionId, content });
  await panel(page, sessionId).locator('.note-mode-bar button').waitFor();
}
export async function assertHostIntact(page) {
  assert.deepEqual(await page.evaluate(() => ({
    lang: document.documentElement.lang, theme: document.documentElement.dataset.theme,
    globals: window.fixture.globalsIntact(), inert: document.getElementById('host-form').inert,
    lockedInert: document.getElementById('host-inert').inert,
    disabled: document.querySelector('#host-form [data-mutation]').disabled,
    fields: [...document.querySelectorAll('#host-form input')].map(input => [input.value, input.readOnly]),
    overlays: document.querySelectorAll('body > .popover, body > dialog, body > .drop-overlay').length,
  })), { lang: 'fr', theme: 'fixture-host', globals: true, inert: false, lockedInert: true, disabled: true,
    fields: [['Host draft', false], ['Host content', false]], overlays: 0 });
}
export async function assertInsideOwnedRoot(host, surface) {
  const outer = await host.boundingBox(), inner = await surface.boundingBox();
  assert.ok(outer && inner, 'Panel and popup are visible');
  assert.ok(inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1,
    `Popup ${JSON.stringify(inner)} escapes panel ${JSON.stringify(outer)}`);
}
