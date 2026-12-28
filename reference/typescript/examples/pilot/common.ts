import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import {
  AINP_VERSION, AinpError, ERROR_CODES, type AinpNodeOptions, type HelloResponse, type Manifest,
} from '../../src/index.ts';

export const basic = {
  profiles: ['core', 'intent', 'channel'], policy: { peering: 'allowlist', channelAcceptance: 'member_consent' },
} satisfies Partial<AinpNodeOptions>;

export class PilotError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

function requireBasic(profiles: Manifest['profiles']) {
  const [major, minor] = AINP_VERSION.split('.');
  for (const p of basic.profiles) {
    const [theirMajor, theirMinor] = (profiles[p] ?? '').split('.');
    if (theirMajor !== major || !(Number(theirMinor) >= Number(minor))) throw new PilotError('basic_profiles_required');
  }
}

export function checkManifest(manifest: Manifest, endpoint?: string) {
  if (endpoint && manifest.endpoint !== endpoint) throw new PilotError('unexpected_endpoint');
  if (!manifest.keys.some((k) => !k.notAfter || Date.parse(k.notAfter) > Date.now())) {
    throw new PilotError('no_active_key');
  }
  requireBasic(manifest.profiles);
}

export function checkHello(reply: HelloResponse) {
  if (reply.status !== 'accepted') throw new PilotError(reply.status === 'pending' ? 'peer_pending' : 'peer_rejected');
  requireBasic(reply.profiles);
}

interface Check {
  name: string;
  status: 'pass' | 'fail' | 'skip';
  reason?: string;
  httpStatus?: number;
}

export class Report {
  readonly mode: 'local' | 'remote';
  readonly checks: Check[] = [];
  readonly metrics: Record<string, number | null> = {};
  peer?: Pick<Manifest['policy'], 'peering' | 'channelAcceptance'> & { profiles: HelloResponse['profiles'] };
  /** Only an unconfirmed withdrawal exposes the random test ID needed for cleanup. */
  cleanupIntentId?: string;

  constructor(mode: Report['mode']) { this.mode = mode; }

  async check<T>(name: string, run: () => T | Promise<T>): Promise<T> {
    try {
      const result = await run();
      this.checks.push({ name, status: 'pass' });
      return result;
    } catch (err) {
      // Never print raw HTTP bodies, stack traces, configuration values or remote error strings.
      const reason = err instanceof PilotError ? err.reason :
        err instanceof AinpError && Object.hasOwn(ERROR_CODES, err.code) ? err.code : 'check_failed';
      const status = err instanceof AinpError ? { httpStatus: err.status } : {};
      this.checks.push({ name, status: 'fail', reason, ...status });
      throw err;
    }
  }

  result() {
    return {
      mode: this.mode, ok: this.checks.length > 0 && !this.checks.some((c) => c.status === 'fail'),
      checks: this.checks, metrics: this.metrics,
      ...(this.peer ? { peer: this.peer } : {}),
      ...(this.cleanupIntentId ? { cleanupIntentId: this.cleanupIntentId } : {}),
    };
  }
}

/** Bind before composing the local node ID so concurrent pilots can use port 0 safely. */
export async function loopback(port = 0) {
  let handler: RequestListener | undefined;
  const server = createServer((req, res) => {
    if (handler) return handler(req, res);
    res.writeHead(503).end();
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new PilotError('missing_tcp_port');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    mount(listener: RequestListener) { handler = listener; },
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
