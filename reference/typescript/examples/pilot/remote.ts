/** Opt-in test-node smoke check. No remote invitations, messages, directory reads or feedback. */
import { randomUUID } from 'node:crypto';
import {
  AinpError, AinpNode, HEADERS, MANIFEST_PATH, exportPublicKey,
} from '../../src/index.ts';
import { approvedPeers, identity, testUrls } from './settings.ts';
import { publicHttps } from './https.ts';
import { AgentMeAdapter } from './agentme.ts';
import { basic, checkHello, checkManifest, loopback, PilotError, type Report } from './common.ts';
import { agentMeRows, assertPublicPayload, lin, post } from './fixtures.ts';

async function config(env: NodeJS.ProcessEnv) {
  const url = testUrls(env);
  const local = await identity(env);
  const peer = url(env.AINP_PEER_URL);
  const pin = env.AINP_PEER_ENDPOINT === undefined ? undefined : url(env.AINP_PEER_ENDPOINT, true);
  if (peer === local.self) throw new PilotError('same_test_node');
  const approved = await approvedPeers(env, url);
  if (approved && !approved.has(peer)) throw new PilotError('peer_not_approved');
  function target(endpoint: string) {
    const verified = url(endpoint, true);
    // Separate nodes may be behind one API gateway, but must never call our own API.
    if (verified === local.endpoint || new URL(verified).origin === local.self) throw new PilotError('same_test_node');
    return verified;
  }
  if (pin) target(pin);
  return { ...local, peer, pin, target };
}

export interface RemoteIO {
  fetch?: typeof fetch;
  listen?: typeof loopback;
}

export async function runRemote(report: Report, env: NodeJS.ProcessEnv, io: RemoteIO = {}) {
  const { self, peer, endpoint, port, key, handleSecret, pin, target } = await report.check('configuration', () => config(env));
  const intentId = 'pilot_' + randomUUID();
  const allowed = new Set([
    'GET ' + self + MANIFEST_PATH,
    'GET ' + peer + MANIFEST_PATH,
  ]);
  let discovered: string | undefined;
  const transport: typeof fetch = async (input, init) => {
    // Discovery can refresh between the initial check and hello. Pin every request.
    if (!allowed.has((init?.method ?? 'GET') + ' ' + String(input))) throw new PilotError('unapproved_destination');
    if (init?.body) assertPublicPayload(String(init.body));
    return (io.fetch ?? publicHttps)(input, { ...init, redirect: 'error' });
  };

  const rows = agentMeRows();
  for (const user of rows.users) {
    user.avatar_url = '';
    user.bio = 'AINP 联调样本，请勿联系。';
  }
  const adapter = new AgentMeAdapter(rows, self, [lin]);
  const node = await report.check('local_node', () => new AinpNode({
    ...basic, node: self, endpoint, name: env.AINP_NODE_NAME ?? 'AINP Basic pilot',
    key, handleSecret, adapter, fetch: transport,
    acceptPeer: (manifest) => {
      if (manifest.node !== peer) return false;
      checkManifest(manifest, discovered ?? pin);
      return true;
    },
  }));
  const listener = await report.check('listen', () => (io.listen ?? loopback)(port));
  try {
    listener.mount((request, response) => {
      const discovery = request.method === 'GET' && request.url === MANIFEST_PATH;
      if (!discovery && request.headers[HEADERS.node] !== peer) {
        response.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({
          error: { code: 'peer_not_allowed', message: 'unapproved test peer', retryable: false },
        }));
        return;
      }
      node.handler(request, response);
    });
    await report.check('public_manifest', async () => {
      // Verify the operator's TLS proxy reaches this instance before sending to the peer.
      const own = await node.client.getManifest(self);
      checkManifest(own, node.endpoint);
      if (!own.keys.some((k) => k.id === key.id && k.publicKey === exportPublicKey(key.publicKey) &&
          (!k.notAfter || Date.parse(k.notAfter) > Date.now()))) {
        throw new PilotError('local_key_mismatch');
      }
    });
    await report.check('peer_manifest', async () => {
      const manifest = await node.client.getManifest(peer);
      checkManifest(manifest, pin);
      // Discover once per run, then restrict signed requests to this exact API and intent.
      discovered = target(manifest.endpoint);
      allowed.add('POST ' + discovered + '/hello');
      allowed.add('POST ' + discovered + '/intents');
      allowed.add('DELETE ' + discovered + '/intents/' + intentId);
    });
    await report.check('signed_hello', async () => {
      const hello = await node.hello(peer);
      checkHello(hello);
      const { peering, channelAcceptance } = (await node.client.getManifest(peer)).policy;
      report.peer = { peering, channelAcceptance, profiles: hello.profiles };
    });

    let accepted = false;
    try {
      await report.check('match_only', async () => {
        const draft = adapter.draft(lin, post);
        const result = await node.submitIntent(peer, lin, { ...draft, ttlHours: 1 }, { intentId, maxCandidates: 1 });
        accepted = true;
        report.metrics.candidatesReceived = result.candidates.length;
      });
    } finally {
      // The peer may have committed a request despite a timeout or malformed receipt.
      report.cleanupIntentId = intentId;
      try {
        await report.check('withdraw', async () => {
          const deleted = await node.withdrawIntent(peer, intentId);
          delete report.cleanupIntentId;
          if (accepted && !deleted) throw new PilotError('missing_test_intent');
        });
      } catch (err) {
        // Allow one immediate retry only for a lost transport receipt. Keep the original
        // failure visible even if cleanup succeeds. Do not retry a quota or policy error.
        if (err instanceof AinpError && err.code === 'internal' && err.retryable && err.retryAfter === undefined) {
          await report.check('withdraw_retry', () => node.withdrawIntent(peer, intentId));
          delete report.cleanupIntentId;
        }
        throw err;
      }
    }
    await report.check('idempotent_withdraw', async () => {
      if (await node.withdrawIntent(peer, intentId)) throw new PilotError('repeat_delete');
    });
    report.checks.push({ name: 'bilateral_channels', status: 'skip', reason: 'requires_coordinated_test_members' });
  } finally {
    await listener.close();
  }
}
