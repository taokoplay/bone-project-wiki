import { createElement as h, useEffect, useRef } from 'react';
import { mountOriginalPanel, panelStyles } from 'bone:original-panel';
import { createPanelEnvironment } from './panel-environment.mjs';

function createBridge(invoke, presentation, close) {
  const lifecycle = new AbortController(), listeners = new Map();
  return {
    panelActions: true,
    async invoke(channel, payload) {
      if (lifecycle.signal.aborted) throw new Error('CANCELLED');
      if (channel === 'app.getLocale') return presentation.current.locale;
      if (channel === 'app.getAppearance') return presentation.current.appearance();
      if (channel === 'ui.closePanel') { close?.(); return null; }
      return invoke(channel, payload, lifecycle.signal);
    },
    on(event, listener) {
      const set = listeners.get(event) || new Set(); listeners.set(event, set); set.add(listener);
      return () => { set.delete(listener); if (!set.size) listeners.delete(event); };
    },
    emit(event, value) { for (const listener of listeners.get(event) || []) listener(value); },
    dispose() { lifecycle.abort(); listeners.clear(); },
  };
}
function hostAppearance(host) {
  const style = host.ownerDocument.defaultView.getComputedStyle(host);
  return { base: style.colorScheme === 'dark' ? 'dark' : 'light' };
}
export function WikiPage({ invoke, sessionId, t, signal, tabActions, visible = true }) {
  const root = useRef(null), mounted = useRef(null);
  const presentation = useRef(null);
  presentation.current = { locale: t('uiLocale'), appearance: () => hostAppearance(root.current) };
  useEffect(() => {
    const host = root.current, bridge = createBridge(invoke, presentation, () => tabActions?.close());
    const environment = createPanelEnvironment(host, bridge);
    environment.addStyle(panelStyles);
    environment.addStyle('.wiki-document{--pi-plugin-titlebar-height:0px;height:100%;position:relative;transform:translateZ(0)}');
    environment.setVisible(visible);
    const panel = mountOriginalPanel(environment);
    const observer = new MutationObserver(() => bridge.emit('appearance:changed', hostAppearance(host)));
    observer.observe(host.ownerDocument.documentElement, { attributes: true });
    mounted.current = { environment, panel, bridge };
    const dispose = () => {
      if (mounted.current?.panel !== panel) return;
      mounted.current = null; panel.dispose(); bridge.dispose(); environment.dispose(); observer.disconnect();
    };
    signal?.addEventListener('abort', dispose, { once: true });
    if (signal?.aborted) dispose();
    return () => { signal?.removeEventListener('abort', dispose); dispose(); };
  }, [invoke, sessionId, signal, tabActions]);
  useEffect(() => { mounted.current?.environment.setVisible(visible); }, [visible]);
  useEffect(() => tabActions?.bindCommands({ refresh: () => mounted.current?.environment.window.wikiUi?.refresh() }), [tabActions]);
  return h('div', { ref: root, className: 'bone-wiki-original', 'aria-label': t('panel'), 'data-session': sessionId,
    style: { height: '100%', width: '100%', minWidth: 0, minHeight: 0, contain: 'layout style', containerName: 'wiki-panel', containerType: 'size' } });
}
export function WikiSidebarPage(props) {
  const { tab } = props.useTabInfo();
  return h(WikiPage, { ...props, signal: tab.signal, tabActions: tab.actions, visible: tab.visible });
}
