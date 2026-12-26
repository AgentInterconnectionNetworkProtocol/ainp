import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AinpError, type AinpNode, type Channel } from '../../src/index.ts';
import type { Action, SandboxAdapter } from './actors.ts';

export interface Result {
  action: Action;
  status: 'pass' | 'skip' | 'fail';
  httpStatus?: number;
}

const delays = [150, 450, 1200];

/** Never make an outbound call while the inbound channel lock is held. */
export class Callbacks {
  #pending = new Set<Promise<void>>();
  #stop = new AbortController();

  schedule(node: AinpNode, adapter: SandboxAdapter, ch: Channel, member: string, action: Action,
    allowed: (peer: string) => boolean, record: (event: Result) => void) {
    const run = async (): Promise<Result> => {
      const messageId = randomUUID();
      for (const [attempt, ms] of delays.entries()) {
        // A callback can beat storage of the initial 201 at the origin. Retry a missing
        // channel or a lost receipt with the same logical operation and fresh signature.
        await delay(ms, undefined, { signal: this.#stop.signal });
        const current = await node.store.getChannel(ch.id);
        if (!current || !allowed(ch.origin) || current.state === 'closed' || current.state === 'declined') {
          return { action, status: 'skip' };
        }
        try {
          if (action === 'ack') {
            await node.sendMessage(ch.id, member, 'AINP sandbox received your test message.', { messageId });
          } else if (action === 'closed') {
            await node.closeChannel(ch.id, member);
          } else {
            await node.respondToChannel(ch.id, member, action);
          }
          await adapter.syncLocal(node, ch.id, member);
          return { action, status: 'pass' };
        } catch (err) {
          if (!(err instanceof AinpError)) throw err;
          if (attempt === delays.length - 1 || err.retryAfter !== undefined ||
              !(err.code === 'not_found' || (err.code === 'internal' && err.retryable))) {
            return { action, status: 'fail', httpStatus: err.status };
          }
        }
      }
      return { action, status: 'fail' };
    };
    const task = run().then(record, () => record({ action, status: this.#stop.signal.aborted ? 'skip' : 'fail' }));
    this.#pending.add(task);
    const remove = () => { this.#pending.delete(task); };
    void task.then(remove, remove);
  }

  async idle() {
    while (this.#pending.size) await Promise.all(this.#pending);
  }

  async close() {
    this.#stop.abort();
    await this.idle();
  }
}
