import { posix } from 'node:path';

export const ROOT = '.bone-project-wiki';
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export function fail(code) { return Object.assign(new Error(code), { code }); }
export function relativePath(value) {
  if (typeof value !== 'string' || value.length > 4096 || value.includes('\\') || value.includes('\0')
      || value !== posix.normalize(value) || value.split('/').some(part => part === '..' || part === '.')
      || !(value === ROOT || value.startsWith(`${ROOT}/`))) throw fail('UNSAFE_PATH');
  return value;
}
function mapped(error) {
  if (error?.code === 'FS_NOT_FOUND') return fail('NOT_FOUND');
  if (['FS_STALE_VERSION', 'FS_ALREADY_EXISTS'].includes(error?.code)) return fail('REVISION_CONFLICT');
  return error;
}

/** Provider-only I/O. Opaque versions belong to the current invocation, never a global cache. */
export class DshFileSystem {
  constructor(current) { this.current = current; }
  pinBinary(call, name, version) {
    if (call.binaryVersions.has(name) && call.binaryVersions.get(name) !== version) throw fail('REVISION_CONFLICT');
    call.binaryVersions.set(name, version);
  }
  async target(name) {
    relativePath(name);
    const call = this.current();
    call.check();
    const { fs, cwd, signal } = call;
    const project = await fs.resolve(cwd, { signal });
    // Reject links at every wiki path component, including an aliased wiki root.
    const parts = name.split('/');
    for (let count = 1; count <= parts.length; count++) {
      const info = await fs.lstat(parts.slice(0, count).join('/'), { cwd }, signal);
      if (info && !['file', 'directory'].includes(info.type)) throw fail('UNSAFE_PATH');
    }
    const wiki = await fs.resolve(ROOT, { cwd, signal });
    const target = await fs.resolve(name, { cwd, signal });
    if (!fs.contains(project, wiki) || !fs.contains(wiki, target)) throw fail('UNSAFE_PATH');
    call.check();
    return { call, target };
  }
  async attempt(run) { try { return await run(); } catch (error) { throw mapped(error); } }
  async readText(name) {
    return this.attempt(async () => {
      const { call, target } = await this.target(name);
      const before = await call.fs.stat(target, call.signal);
      if (!before) { call.observed.set(name, null); throw fail('NOT_FOUND'); }
      if (before.type !== 'file') throw fail('NOT_A_FILE');
      const bytes = await call.fs.readBytes(target, call.signal, MAX_FILE_BYTES);
      const after = await call.fs.stat(target, call.signal);
      call.check();
      if (!after || before.version !== after.version) throw fail('REVISION_CONFLICT');
      if (call.published.has(name) && call.published.get(name) !== after.version) throw fail('REVISION_CONFLICT');
      call.observed.set(name, after.version);
      if (bytes.includes(0)) throw fail('BINARY_FILE');
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    });
  }
  async writable(call, target) {
    call.check();
    const policy = await call.context.get('sandboxPolicy')?.resolve({ session: call.agent.session });
    if (!policy && call.fs.sandboxMode !== undefined) throw fail('SANDBOX_POLICY_REQUIRED');
    if (policy?.mode === 'read-only') throw fail('READ_ONLY');
    if (policy && !['workspace-write', 'danger-full-access'].includes(policy.mode)) throw fail('SANDBOX_POLICY_REQUIRED');
    if (policy?.mode === 'workspace-write') {
      const roots = [policy.workspaceRoot, ...(policy.additionalWritableRoots || [])];
      let allowed = false;
      for (const root of roots) {
        if (typeof root === 'string' && call.fs.contains(await call.fs.resolve(root, { signal: call.signal }), target)) allowed = true;
      }
      if (!allowed) throw fail('SANDBOX_DENIED');
    }
    call.check();
    return policy;
  }
  async writeText(name, content) {
    return this.attempt(async () => {
      if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_FILE_BYTES) throw fail('FILE_TOO_LARGE');
      const { call, target } = await this.target(name);
      const policy = await this.writable(call, target);
      if (!call.observed.has(name)) {
        const info = await call.fs.stat(target, call.signal);
        if (info) throw fail('REVISION_REQUIRED');
        call.observed.set(name, null);
      }
      const version = call.observed.get(name);
      const intent = version === null ? { kind: 'createIfAbsent' } : { kind: 'replaceIfVersion', version };
      const outcome = await call.fs.writeText(target, content, intent, call.signal, policy);
      call.observed.set(name, outcome.version);
      call.published.set(name, outcome.version);
      call.check();
    });
  }
  async stat(name) {
    const { call, target } = await this.target(name);
    const info = await call.fs.stat(target, call.signal);
    call.check();
    if (!info) { call.observed.set(name, null); throw fail('NOT_FOUND'); }
    if (call.binaryVersions.has(name)) this.pinBinary(call, name, info.version);
    return { size: info.size, version: info.version, isDirectory: info.type === 'directory' };
  }
  async list(name) {
    return this.attempt(async () => {
      const { call, target } = await this.target(name);
      const rows = await call.fs.listDir(target, call.signal);
      call.check();
      if (rows.length > 1000) throw fail('LIBRARY_SCAN_LIMIT');
      const entries = [];
      for (const row of rows.filter(row => row.type === 'file' || row.type === 'directory')) {
        if (!row.name || row.name.includes('/') || row.name.includes('\\') || !call.fs.contains(target, row.target)) throw fail('UNSAFE_PATH');
        const version = row.version ?? (row.type === 'file' && !row.name.endsWith('.md') ? (await call.fs.stat(row.target, call.signal))?.version : undefined);
        const filename = `${name}/${row.name}`;
        if (row.type === 'file' && !row.name.endsWith('.md') && version !== undefined && !call.observed.has(filename)) call.observed.set(filename, version);
        entries.push({ name: row.name, path: `${name}/${row.name}`, isDirectory: row.type === 'directory', size: row.size, version });
      }
      call.check();
      return entries;
    });
  }
  async remove(name) {
    return this.attempt(async () => {
      const { call, target } = await this.target(name);
      const policy = await this.writable(call, target);
      const info = await call.fs.stat(target, call.signal);
      if (!info) throw fail('NOT_FOUND');
      if (info.type !== 'file') throw fail('DIRECTORY_REMOVE_UNAVAILABLE');
      // A prior body observation fences delete/rename against another host's edit.
      const version = call.observed.has(name) ? call.observed.get(name) : call.binaryVersions.get(name) ?? info.version;
      if (version === null) throw fail('REVISION_CONFLICT');
      await call.fs.deleteFile(target, { version }, call.signal, policy);
      call.observed.set(name, null);
      call.check();
    });
  }
  async readRange(name, offset, length) {
    const { call, target } = await this.target(name);
    if (![offset, length].every(Number.isSafeInteger) || offset < 0 || length < 0 || length > 1024 * 1024) throw fail('INVALID_RANGE');
    const before = await call.fs.stat(target, call.signal);
    if (!before || before.type !== 'file') throw fail('NOT_FOUND');
    this.pinBinary(call, name, before.version);
    const bytes = await call.fs.readByteRange(target, { offset, length }, call.signal);
    const after = await call.fs.stat(target, call.signal);
    call.check();
    if (!after || before.version !== after.version) throw fail('REVISION_CONFLICT');
    return { bytes, totalSize: after.size };
  }
  async readPreview(name) {
    const { call, target } = await this.target(name);
    const mime = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp', gif:'image/gif', svg:'image/svg+xml', pdf:'application/pdf', mp3:'audio/mpeg', wav:'audio/wav', mp4:'video/mp4', webm:'video/webm' }[posix.extname(name).slice(1).toLowerCase()];
    if (!mime) throw fail('PREVIEW_UNAVAILABLE');
    const before = await call.fs.stat(target, call.signal);
    if (!before || before.type !== 'file') throw fail('NOT_FOUND');
    this.pinBinary(call, name, before.version);
    const bytes = await call.fs.readBytes(target, call.signal, 10 * 1024 * 1024);
    const after = await call.fs.stat(target, call.signal);
    if (!after || before.version !== after.version) throw fail('REVISION_CONFLICT');
    call.check();
    return { dataUrl: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`, mimeType: mime, size: bytes.length };
  }
}
