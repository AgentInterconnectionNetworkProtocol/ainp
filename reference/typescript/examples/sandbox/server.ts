import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { AINP_VERSION, AinpError, AinpNode, HEADERS, MANIFEST_PATH, RateLimiter } from '../../src/index.ts';
import { basic, loopback, PilotError } from '../pilot/common.ts';
import { publicHttps } from '../pilot/https.ts';
import { identity, portNumber, testUrls } from '../pilot/settings.ts';
import { admission, localOrigin } from './access.ts';
import { SandboxAdapter } from './actors.ts';
import { Callbacks, type Result } from './callbacks.ts';

interface Options {
  local?: boolean;
  /** Programmatic overrides for loopback tests, never taken from remote requests or CLI settings. */
  fetch?: typeof fetch;
  listen?: typeof loopback;
  record?: (event: Result) => void;
}

function reject(response: ServerResponse, error: AinpError) {
  response.writeHead(error.status, {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', [HEADERS.version]: AINP_VERSION,
  }).end(JSON.stringify(error.toBody()));
}

/** A disposable Basic host. The only unauthenticated endpoint is the public manifest. */
export async function startSandbox(env: NodeJS.ProcessEnv, options: Options = {}) {
  const local = options.local === true;
  const access = await admission(env, local);
  const settings = local ? undefined : await identity(env);
  const testUrl = testUrls(local ? {} : env);
  const listener = await (options.listen ?? loopback)(settings?.port ?? portNumber(env, 0));
  const jobs = new Callbacks();
  let stopping = false;
  try {
    const self = settings?.self ?? listener.origin;
    const permits = (peer: string) => !stopping && peer !== self && access.permits(peer);
    const transport: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (local) localOrigin(url.origin);
      else testUrl(url.href, true);
      if (stopping || url.origin === self) throw new PilotError('unavailable_destination');
      // This node only fetches manifests and replies to channels initiated by a signed peer.
      // Never use profile links, contact fields or arbitrary URLs from request bodies.
      if (url.pathname === MANIFEST_PATH && !permits(url.origin)) throw new PilotError('unapproved_destination');
      return (options.fetch ?? (local ? fetch : publicHttps))(input, { ...init, redirect: 'error' });
    };

    const adapter: SandboxAdapter = new SandboxAdapter(self, access.policy.channelAcceptance, (ch, id, action) => {
      jobs.schedule(node, adapter, ch, id, action, permits, options.record ?? (() => {}));
    });
    const node: AinpNode = new AinpNode({
      node: self, endpoint: settings?.endpoint, name: env.AINP_NODE_NAME ?? 'AINP Basic sandbox',
      description: 'Synthetic members only. Use test data. No real accounts or transactions.',
      profiles: [...basic.profiles], policy: access.policy, adapter, allowInsecureLocalhost: local,
      key: settings?.key, handleSecret: settings?.handleSecret ?? randomBytes(32).toString('hex'),
      acceptPeer: (m) => permits(m.node), fetch: transport,
    });
    // Rate limiting before discovery complements the node's per-peer limits after authentication.
    const limiter = new RateLimiter({ hello: 240 });
    let active = 0;
    listener.mount((req, res) => {
      if (req.method === 'GET' && req.url === MANIFEST_PATH) return node.handler(req, res);
      const sender = req.headers[HEADERS.node];
      if (typeof sender !== 'string') return reject(res, new AinpError('unauthenticated', 'missing node id'));
      if (!permits(sender)) return reject(res, new AinpError('peer_not_allowed', 'test peer not admitted'));
      const wait = limiter.take('*', 'hello');
      if (active >= 32 || wait > 0) {
        return reject(res, new AinpError('rate_limited', 'sandbox busy', { retryAfter: wait || 1 }));
      }
      active++;
      res.once('close', () => { active--; });
      node.handler(req, res);
    });
    return {
      node, adapter, origin: listener.origin, idle: () => jobs.idle(),
      async reload() {
        const count = await access.reload();
        // A removed peer needs a fresh handshake after re-admission.
        for (const peer of await node.store.listPeers()) {
          if (!permits(peer.node) && peer.status === 'accepted') {
            await node.store.savePeer({ ...peer, status: 'pending', negotiatedProfiles: {} });
          }
        }
        return count;
      },
      async close() {
        if (stopping) return;
        stopping = true;
        await Promise.all([listener.close(), jobs.close()]);
      },
    };
  } catch (err) {
    await listener.close();
    throw err;
  }
}
