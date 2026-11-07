import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { DshWikiHost } from '../host.mjs';
const api = process.env.DSH_API_ROOT;
if (!api) throw new Error('Set DSH_API_ROOT to installed DSH package links.');
const { Context } = await import(pathToFileURL(path.join(api, 'cordis/lib/index.js')));
const { LocalFileSystem } = await import(pathToFileURL(path.join(api, 'dsh-fs-local/lib/index.js')));
export async function fixture(t) {
  const root = await fs.mkdtemp(path.join(process.env.PI_SCRATCH_DIR || tmpdir(), 'wiki-dsh-test-'));
  const ctx = new Context();
  const provider = new LocalFileSystem(ctx, { cwd: root, diffBasisMaxBytes: 10 * 1024 * 1024 });
  let mode = 'workspace-write', preferences = '';
  const host = new DshWikiHost(ctx, { get: async () => ({ personalPreferences: preferences }), set: async value => { preferences = value.personalPreferences; } });
  function agent(name) {
    const cwd = path.join(root, name);
    return { session: { id: name, header: { cwd } }, ctx: { get: key => key === 'fs' ? provider : key === 'sandboxPolicy' ? { resolve: async () => ({ mode, workspaceRoot: cwd }) } : undefined } };
  }
  const a = agent('A'), b = agent('B');
  await Promise.all([fs.mkdir(a.session.header.cwd), fs.mkdir(b.session.header.cwd)]);
  t.after(async () => { host.dispose(); await fs.rm(root, { recursive: true, force: true }); });
  const call = (actor, action, input = {}) => host.invoke(actor, 'wiki', { action, workspacePath: actor.session.header.cwd, ...input });
  return { root, host, provider, a, b, call, setMode: value => { mode = value; } };
}
