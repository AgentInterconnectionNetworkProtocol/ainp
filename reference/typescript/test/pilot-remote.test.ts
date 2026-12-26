import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runPilot } from '../examples/pilot-interop.ts';
import { basic, loopback } from '../examples/pilot/common.ts';
import { assertPublicPayload, duxingluPilot } from '../examples/pilot/fixtures.ts';
import {
  AinpNode, MANIFEST_PATH, exportPrivateKeyPem, generateNodeKey, type Manifest, type SubmitIntentRequest,
} from '../src/index.ts';

const self = 'https://home.example', peer = 'https://partner.example';
const endpoint = 'https://hub.partner.example/routes/test-9';
const homeEndpoint = 'https://edge.home.example/partners/messages/v1';

async function sandbox(t: TestContext, opts: {
  pending?: boolean;
  losePost?: boolean;
  lostDeletes?: number;
  empty?: boolean;
  open?: boolean;
  sharedGateway?: boolean;
  noChannel?: boolean;
  manifest?: (m: Manifest, fetchNumber: number) => void;
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ainp-pilot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = generateNodeKey('test-signer');
  const pem = join(dir, 'pilot.pem');
  await writeFile(pem, exportPrivateKeyPem(key.privateKey), { mode: 0o600 });
  const selfApi = opts.sharedGateway ? new URL(endpoint).origin + '/tenant/home' : homeEndpoint;
  const env = {
    AINP_PEER_URL: peer, AINP_NODE_URL: self, AINP_ENDPOINT: selfApi,
    AINP_BLOCKED_HOSTS: 'DEPLOY.example, api.deploy.example', AINP_ALLOWLIST: peer,
    AINP_HANDLE_SECRET: 'PRIVATE-SECRET-ONLY-IN-LOCAL-ADAPTER', AINP_KEY_FILE: pem, AINP_KEY_ID: key.id,
  };
  const partnerListener = await loopback();
  t.after(() => partnerListener.close());
  const traffic: string[] = [];
  const sent: SubmitIntentRequest[] = [];
  let home = '', discoveries = 0, deletes = 0;
  // Replace only the HTTPS reverse proxies. Both nodes, manifests, signatures, stores and HTTP
  // handlers are real, and only the allocated loopback listeners can receive a packet.
  const transport: typeof fetch = async (url, init) => {
    const { origin, pathname } = new URL(String(url));
    const method = init?.method ?? 'GET';
    traffic.push(method + ' ' + String(url));
    assert.equal(init?.redirect, 'error');
    const target = origin === self || String(url).startsWith(selfApi + '/') ? home :
      origin === peer || origin === new URL(endpoint).origin ? partnerListener.origin : '';
    assert.ok(target.startsWith('http://127.0.0.1:'));
    if (init?.body) assertPublicPayload(String(init.body));
    const response = await fetch(target + pathname, init);
    if (opts.noChannel && pathname.endsWith('/hello')) {
      const body = await response.json() as { profiles: Manifest['profiles'] };
      delete body.profiles.channel;
      return Response.json(body);
    }
    if (origin === peer && pathname === MANIFEST_PATH && opts.manifest) {
      const copy = await response.json() as Manifest;
      opts.manifest(copy, ++discoveries);
      return Response.json(copy);
    }
    if (method === 'POST' && pathname.endsWith('/intents')) {
      sent.push(JSON.parse(String(init!.body)));
      if (opts.losePost) {
        await response.arrayBuffer();
        throw new Error('PRIVATE-TRANSPORT-DETAILS');
      }
    }
    if (method === 'DELETE' && ++deletes <= (opts.lostDeletes ?? 0)) {
      await response.arrayBuffer();
      throw new Error('PRIVATE-WITHDRAWAL-DETAILS');
    }
    return response;
  };
  const adapter = duxingluPilot();
  if (opts.empty) adapter.members.clear();
  const partner = new AinpNode({
    ...basic, node: peer, name: '独行录', endpoint, adapter, handleSecret: 'test-only',
    ...(opts.open ? { policy: { peering: 'open', channelAcceptance: 'auto' } as const } : {}),
    fetch: transport, acceptPeer: (m) => !opts.pending && m.node === self,
  });
  partnerListener.mount(partner.handler);
  const run = () => runPilot(env, {
    fetch: transport,
    listen: async (port) => {
      assert.equal(port, 7102);
      const listener = await loopback();
      home = listener.origin;
      return listener;
    },
  });
  return { run, env, partner, adapter, traffic, sent };
}

test('remote mode uses two signed nodes behind loopback proxies and cleans up its sole synthetic intent', async (t) => {
  const { run, partner, adapter, traffic, sent } = await sandbox(t);
  const result = await run();
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.mode, 'remote');
  assert.equal(result.metrics.candidatesReceived, 1);
  assert.equal(result.checks.find((c) => c.name === 'bilateral_channels')?.status, 'skip');
  assert.equal((await partner.store.getPeer(self))?.status, 'accepted');
  assert.equal((await partner.store.getPeer(self))?.manifest.endpoint, homeEndpoint);
  assert.equal(traffic.filter((row) => row === 'GET ' + self + MANIFEST_PATH).length, 2);
  assert.equal(sent.length, 1);
  const { intent, maxCandidates } = sent[0]!;
  assert.equal(maxCandidates, 1);
  assert.equal(intent.visibility, 'match_only');
  assert.ok(Date.parse(intent.expiresAt) - Date.parse(intent.createdAt) <= 3600000);
  assert.deepEqual(traffic.filter((r) => !r.startsWith('GET ')), [
    'POST ' + endpoint + '/hello', 'POST ' + endpoint + '/intents',
    'DELETE ' + endpoint + '/intents/' + intent.id, 'DELETE ' + endpoint + '/intents/' + intent.id,
  ]);
  assert.equal(await partner.store.isIntentWithdrawn(self, intent.id), true);
  assert.equal((await partner.store.listInboundIntents()).length, 0);
  assert.deepEqual(adapter.externalFeed, []);
  assert.equal(adapter.inbox.length, 0);
  assertPublicPayload(JSON.stringify(result));
});

test('one gateway can route separate API prefixes for two independently discovered nodes', async (t) => {
  const { run, env, partner, traffic } = await sandbox(t, { sharedGateway: true });
  assert.equal(new URL(env.AINP_ENDPOINT).origin, new URL(endpoint).origin);
  assert.notEqual(env.AINP_ENDPOINT, endpoint);
  const result = await run();
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal((await partner.store.getPeer(self))?.manifest.endpoint, env.AINP_ENDPOINT);
  assert.ok(traffic.includes('POST ' + endpoint + '/hello'));
});

test('outbound checks honor a file allowlist before sending requests, including an empty list', async (t) => {
  const { run, env, traffic } = await sandbox(t);
  const settings: NodeJS.ProcessEnv = env;
  const path = env.AINP_KEY_FILE + '.peers';
  settings.AINP_ALLOWLIST_FILE = path;
  assert.equal((await run()).checks.at(-1)?.reason, 'two_allowlists');
  delete settings.AINP_ALLOWLIST;
  assert.equal((await run()).checks.at(-1)?.reason, 'unreadable_allowlist');
  await writeFile(path, '');
  assert.equal((await run()).checks.at(-1)?.reason, 'peer_not_approved');
  assert.deepEqual(traffic, []);
  await writeFile(path, 'https://other.example\n' + peer);
  assert.equal((await run()).ok, true);
});

test('a valid empty candidate set passes basic transport checks without reporting a match', async (t) => {
  const { run } = await sandbox(t, { empty: true });
  const result = await run();
  assert.equal(result.ok, true);
  assert.equal(result.metrics.candidatesReceived, 0);
});

test('pending approval does not send an intent and local configuration failures never start a listener', async (t) => {
  const { run, sent, env } = await sandbox(t, { pending: true });
  const pending = await run();
  assert.equal(pending.ok, false);
  assert.equal(pending.checks.at(-1)?.reason, 'peer_pending');
  assert.equal(sent.length, 0);
  let calls = 0;
  const never = async (): Promise<never> => { calls++; throw new Error('should not run'); };
  for (const change of [
    { AINP_PEER_URL: 'http://peer.example' }, { AINP_NODE_URL: peer }, { AINP_NODE_URL: 'https://deploy.example.' },
    { AINP_PEER_URL: 'https://DEPLOY.example' }, { AINP_PEER_ENDPOINT: 'https://api.deploy.example/v1' },
    { AINP_ALLOWLIST: '' }, { AINP_ALLOWLIST: 'https://another.example' }, { AINP_ENDPOINT: 'http://home.example/a' },
    { AINP_PEER_ENDPOINT: 'https://me@other.example/api' }, { AINP_NODE_URL: '' }, { AINP_PORT: '-5' },
    { AINP_KEY_FILE: '' }, { AINP_HANDLE_SECRET: 'short' }, { AINP_KEY_FILE: env.AINP_KEY_FILE + '.missing' },
  ]) {
    const result = await runPilot({ ...env, ...change }, { fetch: never, listen: never });
    assert.equal(result.ok, false);
    assert.equal(result.checks.at(-1)?.name, 'configuration');
    assertPublicPayload(JSON.stringify(result));
    assert.equal(JSON.stringify(result).includes(env.AINP_KEY_FILE), false);
  }
  assert.equal(calls, 0);
});

test('remote preflight validates identity, Basic, live keys and endpoint admission before hello', async (t) => {
  for (const change of [
    (m: Manifest) => { m.node = 'https://wrong.example'; },
    (m: Manifest) => { delete m.profiles.channel; },
    (m: Manifest) => { m.keys[0]!.notAfter = '2000-01-01T00:00:00Z'; },
    (m: Manifest) => { m.endpoint = 'https://api.deploy.example/test'; },
    (m: Manifest) => { m.endpoint = homeEndpoint; },
    (m: Manifest) => { m.profiles.intent = '0.0'; },
  ]) {
    const { run, traffic } = await sandbox(t, { manifest: change });
    const result = await run();
    assert.equal(result.ok, false);
    assert.equal(result.checks.at(-1)?.name, 'peer_manifest');
    assert.ok(traffic.every((request) => request.startsWith('GET ')));
  }
});

test('remote Basic accepts different policies and negotiates newer minor versions without a path hint', async (t) => {
  const { run, traffic } = await sandbox(t, { open: true, manifest: (m) => { m.profiles.intent = '0.2'; } });
  const result = await run();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(traffic.includes('POST ' + endpoint + '/hello'));
  assert.deepEqual(result.peer, {
    peering: 'open', channelAcceptance: 'auto', profiles: { core: '0.1', intent: '0.1', channel: '0.1' },
  });
});

test('an optional endpoint pin and the actual hello agreement both constrain the pilot', async (t) => {
  const { env, run, traffic } = await sandbox(t, { noChannel: true });
  Object.assign(env, { AINP_PEER_ENDPOINT: 'https://wrong.example/v2' });
  assert.equal((await run()).checks.at(-1)?.reason, 'unexpected_endpoint');
  assert.ok(traffic.every((request) => request.startsWith('GET ')));
  Object.assign(env, { AINP_PEER_ENDPOINT: endpoint });
  assert.equal((await run()).checks.at(-1)?.reason, 'basic_profiles_required');
  assert.ok(traffic.includes('POST ' + endpoint + '/hello'));
  assert.ok(!traffic.includes('POST ' + endpoint + '/intents'));
});

test('an endpoint change during hello cannot send a signed request outside the configured pilot', async (t) => {
  const { run, traffic } = await sandbox(t, { manifest: (m, n) => {
    if (n > 1) m.endpoint = 'https://other.example/ainp/v1';
  } });
  const result = await run();
  assert.equal(result.ok, false);
  assert.equal(result.checks.at(-1)?.name, 'signed_hello');
  assert.ok(traffic.every((request) => request.startsWith('GET ')));
});

test('an uncertain POST receipt still causes withdrawal and the run fails without printing private errors', async (t) => {
  const { run, sent, partner } = await sandbox(t, { losePost: true });
  const result = await run();
  assert.equal(result.ok, false);
  assert.equal(result.checks.find((c) => c.name === 'match_only')?.status, 'fail');
  assert.equal(result.checks.find((c) => c.name === 'withdraw')?.status, 'pass');
  assert.equal(await partner.store.isIntentWithdrawn(self, sent[0]!.intent.id), true);
  assertPublicPayload(JSON.stringify(result));
});

test('an uncertain withdrawal retries once and reports the synthetic ID only if cleanup remains unconfirmed', async (t) => {
  for (const lostDeletes of [1, 2]) {
    const { run, sent, traffic } = await sandbox(t, { lostDeletes });
    const result = await run();
    assert.equal(result.ok, false);
    assert.equal(result.checks.find((c) => c.name === 'withdraw')?.status, 'fail');
    assert.equal(result.checks.at(-1)?.name, 'withdraw_retry');
    assert.equal(result.checks.at(-1)?.status, lostDeletes === 1 ? 'pass' : 'fail');
    assert.equal(result.cleanupIntentId, lostDeletes === 1 ? undefined : sent[0]!.intent.id);
    assert.equal(traffic.filter((r) => r.startsWith('DELETE ')).length, 2);
    assertPublicPayload(JSON.stringify(result));
  }
});
