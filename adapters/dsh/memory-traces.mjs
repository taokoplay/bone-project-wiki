import traces from '../../recall-traces.cjs';

const missing = error => ['NOT_FOUND', 'FS_NOT_FOUND'].includes(error?.code);

/** Publication ownership is the provider's returned version, never a fresh observation. */
export async function writeTrace(host, call, explanation, sessionId, own) {
  const trace = traces.makeRecallTrace(explanation, { sessionId });
  const api = host.api.fs;
  let files = [];
  try { files = await api.list(traces.TRACE_ROOT); }
  catch (error) { if (!missing(error)) throw error; }
  if (files.length >= traces.TRACE_SCAN_LIMIT) throw new Error('TRACE_DIRECTORY_LIMIT');
  const name = `${traces.TRACE_ROOT}/${traces.traceFilename(trace)}`;
  const raw = JSON.stringify(trace);
  if (Buffer.byteLength(raw) > traces.TRACE_MAX_BYTES) throw new Error('TRACE_FILE_LIMIT');
  try { await api.writeText(name, raw); }
  finally {
    // The adapter records the outcome before its post-await cancellation check.
    const version = call.published.get(name);
    if (version !== undefined) own({ name, version, cwd: call.cwd, provider: call.fs });
  }
  if (await api.readText(name) !== raw) throw new Error('WRITE_VERIFY_FAILED');
  const keep = [...files.filter(file => !file.isDirectory && traces.TRACE_FILENAME.test(file.name)).map(file => file.path), name].sort().reverse();
  for (const old of keep.slice(traces.TRACE_LIMIT)) {
    await api.readText(old);
    await api.remove(old);
  }
}

export async function removeOwnedTrace(host, agent, owned) {
  if (!owned) return;
  // A fresh operation still enforces host/agent lifetime, project, target and sandbox policy.
  await host.run(agent, undefined, async call => {
    if (call.cwd !== owned.cwd || call.fs !== owned.provider) throw new Error('WORKSPACE_CHANGED');
    call.observed.set(owned.name, owned.version);
    try { await host.api.fs.remove(owned.name); }
    catch (error) { if (!missing(error)) throw error; }
  });
}
