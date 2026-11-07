import { createElement as h } from 'react';
import { createInvoker } from './transport.mjs';
import { WikiPage, WikiSidebarPage } from './page.mjs';
import { en, zh } from './locales.mjs';
export const ID = '@bone/dsh-project-wiki', KIND = 'bone-project-wiki', NS = 'boneProjectWiki';
export { WikiPage, WikiSidebarPage, createInvoker };
function BookIcon() {
  return h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true },
    h('path', { d: 'M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1Zm0 0v15' }));
}
export function applyUI(ctx) {
  ctx.effect(() => ctx.locale.register(NS, 'en', en), 'bone-wiki: English');
  ctx.effect(() => ctx.locale.register(NS, 'zh', zh), 'bone-wiki: Chinese');
  const t = ctx.locale.bind(NS);
  ctx.effect(() => ctx.sidebarRightTabs.register({ id: ID, kind: KIND, priority: 'extension', keepMounted: true,
    title: () => t('panel'), guide: [{ id: 'project-wiki', order: 40, title: () => t('panel'), description: () => t('description'), icon: BookIcon }],
  }), 'bone-wiki: native page type');
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: ID, locale: NS, inject: sessionId => ({ invoke: createInvoker(ctx, sessionId) }),
  }, WikiSidebarPage)), 'bone-wiki: native page body');
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title', key: ID, locale: NS,
  }, ({ t: translate }) => translate('panel'))), 'bone-wiki: native page title');
  ctx.effect(() => ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view', id: KIND, order: 50, label: () => t('panel'), locale: NS,
    inject: sessionId => ({ invoke: createInvoker(ctx, sessionId) }),
  }, WikiPage)), 'bone-wiki: conversation view');
}
