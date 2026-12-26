/** Opt-in test-node smoke check. No remote invitations, messages, directory reads or feedback. */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  AinpError, AinpNode, HEADERS, MANIFEST_PATH, exportPublicKey, importPrivateKeyPem, normalizeNodeId,
} from '../../src/index.ts';
import { normalizeEndpoint } from '../../src/transport/client.ts';
import { AgentMeAdapter } from './agentme.ts';
import { basic, checkHello, checkManifest, loopback, PilotError, type Report } from './common.ts';
import { agentMeRows, assertPublicPayload, lin, post } from './fixtures.ts';

function testUrl(raw: string | undefined, endpoint = false) {
  if (!raw) throw new PilotError('missing_test_url');
  const url = endpoint ? normalizeEndpoint(raw) : normalizeNodeId(raw);
  const host = new URL(url).hostname.replace(/\.$/, '');
  if (/^(?:(?:www|api|mcp)\.)?(?:agent-me\.cn|opcmenu\.com)$/.test(host)) {
    throw new PilotError('production_host_forbidden');
  }
  return url;
}

async function config(env: NodeJS.ProcessEnv) {
  const peer = testUrl(env.AINP_PEER_URL);
  const self = testUrl(env.AINP_NODE_URL);
  const endpoint = testUrl(env.AINP_PEER_ENDPOINT ?? peer + '/ainp/v1', true);
  if (self === peer || new URL(endpoint).origin === self) throw new PilotError('same_test_node');
  const port = Number(env.AINP_PORT ?? '7102');
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new PilotError('invalid_port');
  const handleSecret = env.AINP_HANDLE_SECRET;
  if (!handleSecret || handleSecret.trim().length < 32) throw new PilotError('missing_handle_secret');
  if (!env.AINP_KEY_FILE) throw new PilotError('missing_signing_key');
  try {
    const key = importPrivateKeyPem(env.AINP_KEY_ID ?? 'pilot-1', await readFile(env.AINP_KEY_FILE, 'utf8'));
    if (key.privateKey.asymmetricKeyType !== 'ed25519') throw new Error();
    return { self, peer, endpoint, port, key, handleSecret };
  } catch {
    throw new PilotError('invalid_signing_key');
  }
}

export interface RemoteIO {
  fetch?: typeof fetch;
  listen?: typeof loopback;
}

export async function runRemote(report: Report, env: NodeJS.ProcessEnv, io: RemoteIO = {}) {
  const { self, peer, endpoint, port, key, handleSecret } = await report.check('configuration', () => config(env));
  const intentId = 'pilot_' + randomUUID();
  const allowed = new Set([
    'GET ' + self + MANIFEST_PATH,
    'GET ' + peer + MANIFEST_PATH,
    'POST ' + endpoint + '/hello',
    'POST ' + endpoint + '/intents',
    'DELETE ' + endpoint + '/intents/' + intentId,
  ]);
  const transport: typeof fetch = async (input, init) => {
    // Discovery can refresh between the initial check and hello. Pin every request.
    if (!allowed.has((init?.method ?? 'GET') + ' ' + String(input))) throw new PilotError('unapproved_destination');
    if (init?.body) assertPublicPayload(String(init.body));
    return (io.fetch ?? fetch)(input, { ...init, redirect: 'error' });
  };

  const rows = agentMeRows();
  for (const user of rows.users) {
    user.avatar_url = '';
    user.bio = 'AINP 联调样本，请勿联系。';
  }
  const adapter = new AgentMeAdapter(rows, peer, [lin]);
  const node = await report.check('local_node', () => new AinpNode({
    ...basic, node: self, endpoint: self + '/api/ainp/v1', name: 'AgentMe (连连AI) · pilot',
    key, handleSecret, adapter, fetch: transport,
    acceptPeer: (manifest) => {
      if (manifest.node !== peer) return false;
      checkManifest(manifest, endpoint);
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
    await report.check('peer_manifest', async () => checkManifest(await node.client.getManifest(peer), endpoint));
    await report.check('signed_hello', async () => checkHello(await node.hello(peer)));

    let accepted = false;
    try {
      await report.check('match_only', async () => {
        const draft = adapter.draft(lin, post, peer);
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
