import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { startDemoNetwork } from '../examples/network.ts';

let port = 7841;
async function pair(t: TestContext, transport?: typeof fetch) {
  const net = await startDemoNetwork({ basePort: port, fetch: transport });
  port += 3;
  t.after(() => net.close());
  const { duxinglu: { node: origin, platform: dx }, lianlian: { node: host, platform: ll } } = net;
  await origin.hello(host.id);
  const { cards } = await origin.searchDirectory(host.id, { roles: ['investor'] });
  const to = cards.find((c) => c.displayName === '陈总')!.handle;
  const invite = (requestId?: string) => origin.openChannel('dx-u3', to, '请问方便吗？', { requestId });
  const states = async (id: string) => Promise.all([origin, host].map(async (node) => (await node.store.getChannel(id))?.state));
  return { origin, host, dx, ll, invite, states };
}

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test('a delayed acceptance receipt cannot reopen a channel closed in flight', { timeout: 5000 }, async (t) => {
  const received = signal(), release = signal();
  const { origin, host, invite, states } = await pair(t, async (url, init) => {
    const res = await fetch(url, init);
    if (init?.method === 'PATCH' && JSON.parse(String(init.body)).state === 'open') {
      received.resolve();
      await release.promise;
    }
    return res;
  });
  const { id } = await invite();
  const accepting = host.respondToChannel(id, 'll-a2', 'open');
  try {
    await received.promise;
    await origin.closeChannel(id, 'dx-u3');
  } finally {
    release.resolve();
  }
  assert.equal((await accepting).state, 'closed');
  assert.deepEqual(await states(id), ['closed', 'closed']);
  await assert.rejects(host.client.call(origin.id, 'PATCH', '/channels/' + id, { state: 'open' }), { code: 'conflict', status: 409 });
  await assert.rejects(host.sendMessage(id, 'll-a2', 'late'), { code: 'channel_not_open' });
});

test('a rejected acceptance reconciles a stale host and preserves the original error', async (t) => {
  let reads = 0;
  const { origin, host, ll, invite, states } = await pair(t, async (url, init) => {
    if (init?.method === 'GET' && String(url).includes('/channels/')) reads++;
    return fetch(url, init);
  });
  const { id } = await invite();
  // The peer committed a cancellation without delivering its notification to the host.
  await origin.store.saveChannel({ ...(await origin.store.getChannel(id))!, state: 'closed' });
  await assert.rejects(host.respondToChannel(id, 'll-a2', 'open'), { code: 'conflict' });
  assert.deepEqual(await states(id), ['closed', 'closed']);
  assert.equal(reads, 1);
  assert.equal(ll.inboxOf('ll-a2').filter((item) => item.kind === 'channel_state' && item.state === 'closed').length, 1);
});

test('a rejected message reconciles a terminal channel but a failed status read cannot mask the error', async (t) => {
  let failRead = true;
  const { origin, host, dx, invite, states } = await pair(t, async (url, init) => {
    if (failRead && init?.method === 'GET' && String(url).includes('/channels/')) throw new Error('offline');
    return fetch(url, init);
  });
  const { id } = await invite();
  await host.respondToChannel(id, 'll-a2', 'open');
  await host.store.saveChannel({ ...(await host.store.getChannel(id))!, state: 'closed' });
  const send = () => origin.sendMessage(id, 'dx-u3', 'late');
  await assert.rejects(send(), { code: 'channel_not_open' });
  assert.deepEqual(await states(id), ['open', 'closed']);
  failRead = false;
  await assert.rejects(send(), { code: 'channel_not_open' });
  assert.deepEqual(await states(id), ['closed', 'closed']);
  assert.equal(dx.inboxOf('dx-u3').filter((item) => item.state === 'closed').length, 1);
  assert.equal((await origin.messages(id, 'dx-u3')).length, 1);
});

test('crossing messages and local double decisions do not deadlock or overwrite state', { timeout: 5000 }, async (t) => {
  const { host, origin, invite, states } = await pair(t);
  const { id } = await invite();
  const decisions = await Promise.allSettled([
    host.respondToChannel(id, 'll-a2', 'open'),
    host.respondToChannel(id, 'll-a2', 'declined'),
  ]);
  assert.deepEqual(decisions.map((r) => r.status), ['fulfilled', 'rejected']);
  await Promise.all([
    host.sendMessage(id, 'll-a2', '可以'), origin.sendMessage(id, 'dx-u3', '多谢'),
  ]);
  assert.deepEqual(await states(id), ['open', 'open']);
  assert.equal((await origin.store.getChannel(id))?.remoteReplied, true);
  for (const node of [host, origin]) assert.equal((await node.store.listMessages(id)).length, 3);
});

test('the adapter sees the persisted initial state once, including a policy override', async (t) => {
  const { host, origin, dx, ll, invite } = await pair(t);
  for (const [platform, node, expected] of [[dx, origin, 'open'], [ll, host, 'pending']] as const) {
    // Both adapters ask to open. Only the auto host can grant it.
    platform.acceptance = 'auto';
    const seen: string[] = [];
    const original = platform.onChannelState.bind(platform);
    platform.onChannelState = async (event) => {
      const { id, state } = event.channel;
      assert.equal((await node.store.getChannel(id))?.state, state);
      assert.equal((await node.store.listMessages(id)).length, 1);
      seen.push(state);
      await original(event);
    };
    const target = (await host.searchDirectory(origin.id, { roles: ['developer'] })).cards[0]!;
    const open = platform === ll ? () => invite('consent') :
      () => host.openChannel('ll-a1', target.handle, 'hello', { requestId: 'auto' });
    const first = await open();
    assert.equal(first.state, expected);
    assert.equal((await open()).id, first.id);
    assert.deepEqual(seen, [expected]);
    const inbox = platform.inbox.filter((item) => item.channelId === first.id);
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0]?.state, expected);
  }
});

test('a decline and cancellation crossing in transit cannot commit competing terminal states', { timeout: 5000 }, async (t) => {
  const cancelling = signal(), release = signal();
  const { host, origin, invite, states } = await pair(t, async (url, init) => {
    if (init?.method === 'PATCH' && JSON.parse(String(init.body)).state === 'closed') {
      cancelling.resolve();
      await release.promise;
    }
    return fetch(url, init);
  });
  const { id } = await invite();
  const close = origin.closeChannel(id, 'dx-u3');
  try {
    await cancelling.promise;
    await assert.rejects(host.respondToChannel(id, 'll-a2', 'declined'), { code: 'conflict' });
  } finally {
    release.resolve();
    await close;
  }
  assert.deepEqual(await states(id), ['closed', 'closed']);
});

test('declined is terminal on both sides, even after a late acceptance', async (t) => {
  const { host, origin, invite, states } = await pair(t);
  const { id } = await invite();
  await host.respondToChannel(id, 'll-a2', 'declined');
  const patch = (state: string) => host.client.call(origin.id, 'PATCH', '/channels/' + id, { state });
  await patch('declined');
  for (const state of ['open', 'closed']) await assert.rejects(patch(state), { code: 'conflict' });
  assert.deepEqual(await states(id), ['declined', 'declined']);
});
