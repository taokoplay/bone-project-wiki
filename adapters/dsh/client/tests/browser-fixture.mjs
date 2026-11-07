import React from 'react';
import { createRoot } from 'react-dom/client';
import { WikiPage, createInvoker } from '../index.mjs';
import { en, zh } from '../locales.mjs';

// Test-only Harness boundary: the registered component and real transport run unchanged.
const calls = [], slots = new Map(), detachedHosts = new Map();
const ctx = { remote: { boneWiki: { async invoke(sessionId, channel, text, signal) {
  const call = { sessionId, channel, payload: JSON.parse(text), aborted: false, settled: false };
  calls.push(call);
  signal?.addEventListener('abort', () => { call.aborted = true; }, { once: true });
  try {
    return await (await fetch('/invoke', { method: 'POST', body: JSON.stringify({ sessionId, channel, payload: call.payload }), signal })).json();
  } finally { call.settled = true; }
} } } };
window.pluginBridge = Object.freeze({ owner: 'host bridge sentinel' });
window.wikiUi = Object.freeze({ owner: 'host UI sentinel' });
const globals = { pluginBridge: window.pluginBridge, wikiUi: window.wikiUi };

function mount(slotId, { sessionId = slotId, locale = 'en', strict = false, visible = true } = {}) {
  let slot = slots.get(slotId);
  if (!slot) {
    const element = document.createElement('section'); element.className = 'fixture-slot'; element.dataset.slot = slotId;
    document.getElementById('panels').append(element);
    slot = { element, root: createRoot(element), actions: {
      close: () => close(slotId),
      bindCommands(commands) { slot.commands = commands; return () => { slot.commands = null; }; },
    } };
    slots.set(slotId, slot);
  }
  slot.abortController = new AbortController();
  slot.props = { invoke: createInvoker(ctx, sessionId), sessionId, t: key => (locale === 'zh-CN' ? zh : en)[key] || key,
    signal: slot.abortController.signal, tabActions: slot.actions, visible };
  slot.strict = strict;
  render(slot);
}
function render(slot) {
  const panel = React.createElement(WikiPage, slot.props);
  slot.root.render(slot.strict ? React.createElement(React.StrictMode, null, panel) : panel);
}
function remember(slotId) {
  const slot = slots.get(slotId), host = slot?.element.querySelector('.bone-wiki-original');
  if (host) detachedHosts.set(slotId, host);
  return slot;
}
function close(slotId) { const slot = remember(slotId); slot.root.unmount(); slot.element.remove(); slots.delete(slotId); }
window.fixture = {
  calls, detachedHosts, mount, close,
  abort(slotId) { const slot = remember(slotId); slot.abortController.abort(); },
  visible(slotId, visible) { const slot = slots.get(slotId); slot.props = { ...slot.props, visible }; render(slot); },
  globalsIntact: () => globals.pluginBridge === window.pluginBridge && globals.wikiUi === window.wikiUi,
};
for (const configuration of window.fixtureConfiguration) mount(configuration.slotId, configuration);
