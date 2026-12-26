import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  AinpNode, MANIFEST_PATH, exportPrivateKeyPem, generateNodeKey, type NodeKeyPair,
} from '../src/index.ts';
import { DemoPlatform } from '../examples/demo-platform.ts';
import { basic, loopback } from '../examples/pilot/common.ts';
import { assertPublicPayload } from '../examples/pilot/fixtures.ts';
import { startSandbox } from '../examples/sandbox/server.ts';
import type { Result } from '../examples/sandbox/callbacks.ts';

const home = 'https://example.test';
const endpoint = 'https://edge.example.test/own/inbox';
const a = 'https://books.example', b = 'https://music.example';
const application = 'https://gateway.partner.example/protocol/v4';
const member = 'user';
const ask = (script: string) => ({ title: 'Integration request', type: 'x-test', tags: ['sandbox-' + script] });

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ainp-host-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const allow = join(dir, 'origins');
  const file = join(dir, 'identity.pem');
  await writeFile(file, exportPrivateKeyPem(generateNodeKey().privateKey), { mode: 0o600 });
  await writeFile(allow, a);
  const env: NodeJS.ProcessEnv = {
    AINP_NODE_URL: home, AINP_ENDPOINT: endpoint, AINP_NODE_NAME: 'Museum',
    AINP_KEY_FILE: file, AINP_KEY_ID: 'stable', AINP_HANDLE_SECRET: 'PRIVATE-HANDLE-SECRET-ONLY-FOR-THIS-SANDBOX',
    AINP_ALLOWLIST_FILE: allow, AINP_BLOCKED_HOSTS: 'blocked.example',
  };
  const targets = new Map<string, string>();
  const events: Result[] = [];
  const traffic: string[] = [];
  let loseNext = '';
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const recipient = targets.get(url.origin);
    assert.ok(recipient?.startsWith('http://127.0.0.1:'), 'test cannot leave loopback');
    if (init?.body) assertPublicPayload(String(init.body));
    assert.equal(init?.redirect, 'error');
    const method = init?.method ?? 'GET';
    traffic.push(method + ' ' + url.href);
    const res = await fetch(recipient + url.pathname, init);
    if (res.ok && method === loseNext && url.origin === new URL(application).origin) {
      loseNext = '';
      await res.arrayBuffer();
      throw new Error('simulated missing receipt');
    }
    return res;
  };
  async function launch() {
    const service = await startSandbox(env, {
      fetch: transport, listen: () => loopback(), record: (e) => events.push(e),
    });
    t.after(() => service.close());
    targets.set(home, service.origin);
    targets.set(new URL(endpoint).origin, service.origin);
    return service;
  }
  async function peer(id: string, key?: NodeKeyPair) {
    const listener = await loopback();
    t.after(() => listener.close());
    const adapter = new DemoPlatform('Participant', [{ id: member, discoverable: true, card: { displayName: 'A' } }]);
    const node = new AinpNode({
      node: id, endpoint: id === a ? application : id + '/bridge', name: 'Participant', key, adapter,
      profiles: basic.profiles, handleSecret: 'peer ' + id, fetch: transport, policy: { peering: 'open' },
    });
    targets.set(id, listener.origin);
    targets.set(new URL(node.endpoint).origin, listener.origin);
    listener.mount(node.handler);
    return { node, adapter };
  }
  return { launch, peer, env, events, traffic, allow, lose: (method: string) => { loseNext = method; } };
}

test('allowlist reload admits additional platforms and revokes old ones before discovery and callbacks', async (t) => {
  const { launch, peer, allow, traffic, events } = await fixture(t);
  const host = await launch();
  const first = (await peer(a)).node;
  const second = (await peer(b)).node;
  assert.equal((await first.hello(home)).status, 'accepted');
  await assert.rejects(second.hello(home), { code: 'peer_not_allowed' });
  assert.ok(!traffic.includes('GET ' + b + MANIFEST_PATH));
  await writeFile(allow, a + '\n' + b + '\n');
  assert.equal(await host.reload(), 2);
  assert.equal((await second.hello(home)).status, 'accepted');
  const [x, y] = await Promise.all([first, second].map((p) => p.submitIntent(home, member, ask('accept'))));
  assert.notEqual(x!.candidates[0]?.card.handle, y!.candidates[0]?.card.handle);
  const card = x!.candidates[0]!.card;
  const ch = await first.openChannel(member, card.handle, 'test');
  assert.equal(ch.state, 'pending');
  await writeFile(allow, b);
  assert.equal(await host.reload(), 1);
  await host.idle();
  assert.equal(events[0]?.status, 'skip');
  assert.ok(traffic.every((request) => !request.startsWith('PATCH ')));
  await assert.rejects(first.submitIntent(home, member, ask('accept')), { code: 'peer_not_allowed' });
  await writeFile(allow, a + '\ninvalid-url');
  await assert.rejects(host.reload());
  assert.equal((await second.submitIntent(home, member, ask('decline'))).candidates.length, 1);
  await writeFile(allow, a);
  await host.reload();
  await assert.rejects(first.submitIntent(home, member, ask('accept')), { code: 'peer_not_allowed' });
  assert.equal((await first.hello(home)).status, 'accepted');
  assert.equal((await first.submitIntent(home, member, ask('accept'))).candidates[0]?.card.handle, card.handle);
});

test('open mode supports a signed request before hello, distinct endpoints, empty results and owner consent', async (t) => {
  const { launch, peer, env, traffic } = await fixture(t);
  delete env.AINP_ALLOWLIST_FILE;
  env.AINP_PEERING = 'open';
  const host = await launch();
  const first = (await peer(a)).node;
  assert.equal((await first.submitIntent(home, member, ask('empty'))).candidates.length, 0);
  assert.ok(!traffic.some((url) => url.endsWith('/hello')));
  assert.equal((await first.hello(home)).status, 'accepted');
  const manifest = await first.client.getManifest(home);
  assert.equal(manifest.endpoint, endpoint);
  assert.deepEqual(manifest.profiles, { core: '0.1', intent: '0.1', channel: '0.1' });
  assert.equal(manifest.policy.channelAcceptance, 'member_consent');
  const pending = await first.submitIntent(home, member, ask('pending'));
  const ch = await first.openChannel(member, pending.candidates[0]!.card.handle, 'wait');
  await assert.rejects(first.sendMessage(ch.id, member, 'too early'), { code: 'channel_not_open' });
  await first.closeChannel(ch.id, member);
  assert.equal((await host.node.store.getChannel(ch.id))?.state, 'closed');
  assertPublicPayload(JSON.stringify(manifest));
});

test('lost signed acceptance and message receipts are retried, with exactly one synthetic reply', async (t) => {
  const { launch, peer, lose, traffic, events } = await fixture(t);
  const host = await launch();
  const { node, adapter } = await peer(a);
  await node.hello(home);
  const match = await node.submitIntent(home, member, ask('accept'));
  const handle = match.candidates[0]!.card.handle;
  const channel = await node.openChannel(member, handle, 'please accept', { requestId: 'one' });
  lose('PATCH');
  await host.idle();
  assert.equal((await node.store.getChannel(channel.id))?.state, 'open');
  assert.equal(host.adapter.binding(channel)?.state, 'open');
  lose('POST');
  await node.sendMessage(channel.id, member, 'do not echo me');
  await host.idle();
  await node.sendMessage(channel.id, member, 'follow up');
  await host.idle();
  const replies = adapter.inbox.filter((item) => item.kind === 'message');
  assert.deepEqual(replies.map((r) => r.text), ['AINP sandbox received your test message.']);
  assert.equal(traffic.filter((row) => row.startsWith('PATCH ' + application)).length, 2);
  assert.equal(traffic.filter((row) => row.startsWith('POST ' + application)).length, 2);
  assert.deepEqual(events, [{ action: 'open', status: 'pass' }, { action: 'ack', status: 'pass' }]);
  assert.equal(host.adapter.rows.negotiation_messages.length, 4);
});

test('a delayed synthetic decision never reopens a channel that the origin cancelled', async (t) => {
  const { launch, peer, events } = await fixture(t);
  const host = await launch();
  const { node } = await peer(a);
  await node.hello(home);
  const { candidates } = await node.submitIntent(home, member, ask('accept'));
  const ch = await node.openChannel(member, candidates[0]!.card.handle, 'cancel');
  await node.closeChannel(ch.id, member);
  await host.idle();
  assert.equal((await node.store.getChannel(ch.id))?.state, 'closed');
  assert.equal(host.adapter.binding(ch)?.state, 'closed');
  assert.deepEqual(events, [{ action: 'open', status: 'skip' }]);
});

test('stable identity and handles survive restart, and auto policy advertises no pending actor', async (t) => {
  const { launch, peer, env } = await fixture(t);
  env.AINP_CHANNEL_ACCEPTANCE = 'auto';
  const { node } = await peer(a);
  async function run() {
    const host = await launch();
    await node.hello(home);
    const manifest = await node.client.getManifest(home);
    assert.equal(manifest.policy.channelAcceptance, 'auto');
    const result = await node.submitIntent(home, member, { type: 'service', title: 'sample' });
    const cards = result.candidates.map(({ card }) => card);
    assert.deepEqual(cards.map((c) => c.tags?.[0]), ['sandbox-accept', 'sandbox-decline', 'sandbox-close']);
    assert.equal((await node.openChannel(member, cards[1]!.handle, 'reject')).state, 'declined');
    const ch = await node.openChannel(member, cards[2]!.handle, 'close');
    assert.equal(ch.state, 'open');
    await node.sendMessage(ch.id, member, 'please close');
    await host.idle();
    assert.equal((await node.store.getChannel(ch.id))?.state, 'closed');
    await host.close();
    return { keys: manifest.keys, cards };
  }
  assert.deepEqual(await run(), await run());
});

test('invalid policies and missing credentials do not open a test listener', async (t) => {
  const { env } = await fixture(t);
  let calls = 0;
  for (const change of [
    { AINP_PEERING: 'open' }, { AINP_PEERING: 'typo' }, { AINP_CHANNEL_ACCEPTANCE: 'broken' },
    { AINP_ALLOWLIST: a }, { AINP_NODE_URL: 'https://blocked.example' },
    { AINP_ENDPOINT: 'https://blocked.example/v1' }, { AINP_KEY_FILE: '' }, { AINP_HANDLE_SECRET: '' },
  ]) {
    await assert.rejects(startSandbox({ ...env, ...change }, {
      listen: async () => { calls++; throw new Error('unexpected listener'); },
    }));
  }
  assert.equal(calls, 0);
});
