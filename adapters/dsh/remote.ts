import { TypertRemoteService, Remote, RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { DshWikiHost } from './host.mjs';

export class BoneWikiRemote extends TypertRemoteService {
  private readonly host: DshWikiHost;
  constructor(ctx: Context, host: DshWikiHost) { super(ctx, 'boneWiki'); this.host = host; }
  /** Invoke the project operation for the Gateway-resolved session. */
  @Remote('invoke')
  async invoke(agent: Agent, channel: string, request: string, signal: AbortSignal): Promise<string> {
    const invocation = this.ctx.invocation;
    if (!invocation || invocation.peer.principal.kind !== 'owner' || invocation.peer.signal.aborted) {
      throw new RemoteError('gateway/bad-request', 'OWNER_ACCESS_REQUIRED', {});
    }
    try {
      if (request.length > 20 * 1024 * 1024) throw new Error('REQUEST_TOO_LARGE');
      const input: unknown = JSON.parse(request);
      return JSON.stringify(await this.host.invoke(agent, channel, input, signal));
    } catch (error) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'CANCELLED', {});
      const text = error instanceof Error ? error.message : '';
      const code = /^[A-Z][A-Z0-9_]+/.exec(text)?.[0] || 'WIKI_OPERATION_FAILED';
      throw new RemoteError('gateway/bad-request', code, {});
    }
  }
}
