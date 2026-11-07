const CHANNELS = new Set(['wiki', 'wiki.save', 'wiki.search', 'wiki.search.cancel']);

export class WikiError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'WikiError';
    this.code = code;
  }
}
export const cancelled = error => error?.name === 'AbortError' || /CANCELLED|PLUGIN_UNLOADED/.test(`${error?.code || ''} ${error?.message || ''}`);
export const conflict = error => /REVISION_CONFLICT/.test(`${error?.code || ''} ${error?.message || ''}`);

/** Bound to the slot occurrence's session, never the foreground sidebar. */
export function createInvoker(ctx, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) throw new WikiError('SESSION_REQUIRED');
  return async (channel, payload, signal) => {
    if (!CHANNELS.has(channel) || !payload || typeof payload !== 'object' || Array.isArray(payload)) throw new WikiError('INVALID_REQUEST');
    if (signal?.aborted) throw new DOMException('CANCELLED', 'AbortError');
    const outer = await ctx.remote.boneWiki.invoke(sessionId, channel, JSON.stringify(payload), signal);
    if (signal?.aborted) throw new DOMException('CANCELLED', 'AbortError');
    if (!outer || typeof outer !== 'object' || typeof outer.ok !== 'boolean') throw new WikiError('INVALID_REMOTE_RESULT');
    if (!outer.ok) {
      const error = outer.error;
      throw new WikiError(typeof error?.code === 'string' ? error.code : 'REMOTE_ERROR', typeof error?.message === 'string' ? error.message : 'REMOTE_ERROR');
    }
    if (typeof outer.value !== 'string') throw new WikiError('INVALID_REMOTE_RESULT');
    let value;
    try { value = JSON.parse(outer.value); } catch { throw new WikiError('INVALID_REMOTE_JSON'); }
    if (!value || typeof value !== 'object') throw new WikiError('INVALID_REMOTE_JSON');
    return value;
  };
}
