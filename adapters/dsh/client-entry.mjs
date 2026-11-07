import { contribution } from './remote-contract.mjs';
import { applyUI } from './client/index.mjs';
export const inject = ['remote'];
export async function apply(ctx) {
  await ctx.remote.$mount(contribution);
  ctx.inject(['remote.boneWiki', 'slots', 'locale', 'sidebarRightTabs', 'sidebarRight'], child => applyUI(child));
}
