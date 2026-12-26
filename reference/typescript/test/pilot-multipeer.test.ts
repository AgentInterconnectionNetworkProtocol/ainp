import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { AinpNode } from '../src/index.ts';
import { basic, loopback } from '../examples/pilot/common.ts';
import { AgentMeAdapter } from '../examples/pilot/agentme.ts';
import { agentMeRows, chen, lin, post } from '../examples/pilot/fixtures.ts';
import { publicAddress, publicHttps } from '../examples/pilot/https.ts';

async function network(t: TestContext) {
  const admitted = new Set<string>();
  const origins = new Set<string>();
  const http: typeof fetch = async (input, init) => {
    assert.ok(origins.has(new URL(String(input)).origin));
    return fetch(input, init);
  };
  const start = async (path: string) => {
    const listener = await loopback();
    origins.add(listener.origin);
    t.after(() => listener.close());
    const adapter = new AgentMeAdapter(agentMeRows(), listener.origin, [lin, chen]);
    const node = new AinpNode({
      ...basic, node: listener.origin, endpoint: listener.origin + path, name: 'Test ' + path, adapter,
      acceptPeer: ({ node }) => admitted.has(node), fetch: http,
      allowInsecureLocalhost: true, handleSecret: 'local only ' + path,
    });
    listener.mount(node.handler);
    return { node, adapter };
  };
  return { admitted, start };
}

test('one AgentMe member can match, invite and withdraw independently through multiple negotiated peers', async (t) => {
  const { admitted, start } = await network(t);
  const { node: home, adapter } = await start('/node/v2/api');
  const { node: a } = await start('/one');
  const { node: b } = await start('/anything/apps/match');
  const { node: outsider } = await start('/elsewhere');
  for (const origin of [home.id, a.id, b.id]) admitted.add(origin);
  await Promise.all([a.hello(home.id), b.hello(home.id), outsider.hello(home.id)]);
  const draft = adapter.draft(lin, post, 'broadcast');
  const sent = await home.broadcastIntent(lin, draft);
  assert.deepEqual(new Set(sent.results.map((r) => r.peer)), new Set([a.id, b.id]));
  assert.ok(sent.results.every((r) => !r.error));
  await assert.rejects(home.submitIntent(outsider.id, lin, draft), { code: 'peer_not_allowed' });

  const ask = async (peer: AinpNode) => peer.submitIntent(home.id, lin, {
    type: 'financing', title: 'AI 种子轮融资', visibility: 'broadcast',
  }, { intentId: 'same-local-id' });
  const [x, y] = await Promise.all([ask(a), ask(b)]);
  const toA = x.candidates[0]!.card, toB = y.candidates[0]!.card;
  assert.equal(toA.displayName, toB.displayName);
  assert.notEqual(toA.handle, toB.handle);
  await assert.rejects(b.openChannel(lin, toA.handle, 'test'), { code: 'handle_unknown' });
  const [first, second] = await Promise.all([a.openChannel(lin, toA.handle, 'one', { requestId: 'same' }),
    b.openChannel(lin, toB.handle, 'two', { requestId: 'same' })]);
  assert.notEqual(first.id, second.id);
  assert.notEqual(adapter.binding(first)?.remoteId, adapter.binding(second)?.remoteId);
  assert.equal(adapter.rows.negotiations.length, 2);
  assert.equal(adapter.rows.negotiation_messages.length, 2);
  await assert.rejects(b.client.call(home.id, 'GET', '/channels/' + first.id), { code: 'not_found' });
  await a.withdrawIntent(home.id, 'same-local-id');
  assert.deepEqual(adapter.externalFeed.map((i) => i.origin), [b.id]);
  await assert.rejects(ask(a), { code: 'conflict' });
  assert.equal((await ask(b)).candidates[0]?.card.handle, toB.handle);
  adapter.blocks.set(chen, new Set([x.intent.requester.handle]));
  assert.equal((await ask(b)).candidates[0]?.card.handle, toB.handle);
  await assert.rejects(a.openChannel(lin, toA.handle, 'blocked'), { code: 'member_unavailable' });
  await home.respondToChannel(first.id, chen, 'declined');
  await home.respondToChannel(second.id, chen, 'open');
  await b.sendMessage(second.id, lin, 'only second');
  assert.equal((await a.store.getChannel(first.id))?.state, 'declined');
  assert.equal((await b.store.getChannel(second.id))?.state, 'open');
  assert.equal(adapter.rows.negotiation_messages.at(-1)?.negotiation_id, adapter.binding(second)?.negotiation.id);
  assert.equal(adapter.rows.negotiation_messages.at(-1)?.sender_id, adapter.binding(second)?.remoteId);
});

test('the public test transport excludes local, private and reserved destinations before opening a socket', async () => {
  for (const address of [
    '::1', '::', '::ffff:127.0.0.1', '2001:db8::23', '2002:7f00:1::', 'fc00::2', 'fe80::1', '64:ff9b::1',
    '127.0.0.1', '0.0.0.0', '10.2.3.4', '192.168.99.99', '172.20.1.1', '100.100.100.100', '169.254.169.254',
    '192.0.2.4', '198.18.10.2', '203.0.113.17', '224.1.1.1', '255.255.255.255', 'not an IP',
  ]) assert.equal(publicAddress(address), false, address);
  for (const address of ['8.8.8.8', '2606:4700:4700::1111']) assert.equal(publicAddress(address), true);
  for (const url of ['http://localhost', 'https://127.0.0.1', 'https://[::1]', 'https://[::ffff:127.0.0.1]']) {
    await assert.rejects(publicHttps(url), /unavailable test destination/);
  }
});
