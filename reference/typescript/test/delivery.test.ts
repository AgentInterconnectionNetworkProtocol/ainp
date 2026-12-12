import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startDemoNetwork, type DemoNetwork } from '../examples/network.ts';
import { ainpTools, type Channel, type Message, type OpenChannelRequest } from '../src/index.ts';

let net: DemoNetwork;
before(async () => {
  net = await startDemoNetwork({ basePort: 7601 });
  for (const a of [net.duxinglu, net.lianlian, net.opcCircle]) {
    for (const b of [net.duxinglu, net.lianlian, net.opcCircle]) if (a !== b) await a.node.hello(b.node.id);
  }
});
after(() => net?.close());

test('simultaneous introductions deliver one opener at each side, even across HTTP retries', async () => {
  const { duxinglu: dx, lianlian: ll } = net;
  const r = await ll.node.submitIntent(dx.node.id, 'll-a1', { title: '小程序开发', type: 'talent' });
  const to = r.candidates[0]!.card.handle;
  const open = () => ll.node.openChannel('ll-a1', to, 'hello', { requestId: 'local-1' });
  const [one, two] = await Promise.all([open(), open()]);
  assert.equal(one.id, two.id);
  assert.equal((await ll.node.messages(one.id, 'll-a1')).length, 1);
  await assert.rejects(ll.node.openChannel('ll-a1', to, 'changed', { requestId: 'local-1' }), { code: 'conflict' });
  const data: OpenChannelRequest = { from: r.intent.requester, requestId: 'wire-2', to, opener: { text: 'again' } };
  const send = () => ll.node.client.call<{ channel: Channel }>(dx.node.id, 'POST', '/channels', data);
  const [first, second] = await Promise.all([send(), send()]);
  assert.equal(first.channel.id, second.channel.id);
  assert.equal(dx.platform.inboxOf('dx-u1').filter((e) => e.channelId === first.channel.id).length, 1);
  assert.equal((await ll.node.peerStats()).find((s) => s.node === dx.node.id)?.stats.channelsOpened, 1);
});

test('a failed inbox delivery can be retried, and only a successful reply counts', async () => {
  const { duxinglu: dx, lianlian: ll } = net;
  const r = await ll.node.submitIntent(dx.node.id, 'll-a1', { title: '小程序开发', type: 'talent' });
  const ch = await ll.node.openChannel('ll-a1', r.candidates[0]!.card.handle, '你好');
  const send = () => dx.node.sendMessage(ch.id, 'dx-u1', '好的', { messageId: 'retry-me' });
  const replies = async () => (await ll.node.peerStats()).find((s) => s.node === dx.node.id)!.stats.channelsReplied;
  const before = await replies();
  const deliver = ll.platform.onMessage;
  try {
    ll.platform.onMessage = async () => { throw new Error('inbox temporarily offline'); };
    await assert.rejects(send(), { code: 'internal' });
    assert.equal((await ll.node.messages(ch.id, 'll-a1')).length, 1);
    assert.equal(await replies(), before);
  } finally {
    ll.platform.onMessage = deliver;
  }
  const [a, b] = await Promise.all([send(), send()]);
  assert.deepEqual(a, b);
  assert.equal(await replies(), before + 1);
  const message: Message = { ...a, text: '补充', id: 'parallel-wire' };
  const retry = () => dx.node.client.call<{ duplicate?: boolean }>(ll.node.id, 'POST', `/channels/${ch.id}/messages`, { message });
  const receipts = await Promise.all([retry(), retry()]);
  assert.equal(receipts.filter((r) => r.duplicate).length, 1);
  assert.deepEqual(ll.platform.inboxOf('ll-a1').filter((e) => e.channelId === ch.id).map((e) => e.text), ['好的', '补充']);
  assert.equal(await replies(), before + 1);
  await assert.rejects(dx.node.sendMessage(ch.id, 'dx-u1', '改写', { messageId: a.id }), { code: 'conflict' });
});

test('member ownership, signed status reads, decline and cancellation respect both participants', async () => {
  const { duxinglu: dx, lianlian: ll, opcCircle: oc } = net;
  const { cards } = await dx.node.searchDirectory(ll.node.id, { roles: ['investor'] });
  const to = cards.find((c) => c.displayName === '陈总')!.handle;
  const ch = await dx.node.openChannel('dx-u3', to, '请问方便吗');
  const read = async () => (await dx.node.client.call<{ channel: Channel }>(ll.node.id, 'GET', '/channels/' + ch.id)).channel;
  assert.equal((await read()).state, 'pending');
  await assert.rejects(oc.node.client.call(ll.node.id, 'GET', '/channels/' + ch.id), { code: 'not_found' });
  await assert.rejects(ll.node.messages(ch.id, 'll-a1'), { code: 'not_found' });
  await assert.rejects(ll.node.respondToChannel(ch.id, 'll-a1', 'open'), { code: 'not_found' });
  await assert.rejects(dx.node.closeChannel(ch.id, 'dx-u2'), { code: 'not_found' });
  await assert.rejects(ll.node.channels(''), { code: 'member_unavailable' });
  await assert.rejects(dx.node.respondToChannel(ch.id, 'dx-u3', 'open'), { code: 'conflict' });
  await dx.node.closeChannel(ch.id, 'dx-u3');
  assert.equal((await read()).state, 'closed');
  await assert.rejects(ll.node.respondToChannel(ch.id, 'll-a2', 'open'), { code: 'conflict' });
  const next = await dx.node.openChannel('dx-u3', to, '新邀请');
  await ll.node.respondToChannel(next.id, 'll-a2', 'declined');
  assert.equal((await ll.node.respondToChannel(next.id, 'll-a2', 'declined')).state, 'declined');
  await assert.rejects(dx.node.sendMessage(next.id, 'dx-u3', 'follow-up'), { code: 'channel_not_open' });
});

test('agent sessions isolate search results, partner destinations, and private channels', async () => {
  const { duxinglu: dx, lianlian: ll } = net;
  assert.throws(() => ainpTools(dx.node, ' '), { code: 'member_unavailable' });
  const tools = (member: string) => {
    const session = ainpTools(dx.node, member);
    return (name: string) => session.find((t) => t.name === 'ainp_' + name)!;
  };
  const a = tools('dx-u3'), b = tools('dx-u1');
  const dir = await a('browse_directory').run({ peer: ll.node.id }) as { cards: { handle: string }[] };
  const args = { handle: dir.cards[0]!.handle, opener: '您好' };
  await assert.rejects(b('open_channel').run(args), { code: 'handle_unknown' });
  await assert.rejects(a('browse_directory').run({ peer: 'https://unknown.example' }), { code: 'peer_not_allowed' });
  const ch = await a('open_channel').run(args) as Channel;
  await assert.rejects(b('read_channel').run({ channelId: ch.id }), { code: 'not_found' });
  await assert.rejects(b('send_message').run({ channelId: ch.id, text: 'hi' }), { code: 'not_found' });
  assert.equal((await a('read_channel').run({ channelId: ch.id }) as Message[]).length, 1);
  assert.doesNotMatch(JSON.stringify(await a('list_channels').run({})), /localMemberId|requestId|privateKey/);
});

test('directory pagination and changing an intent back to match-only', async () => {
  const { duxinglu: dx, lianlian: ll } = net;
  const page = await ll.node.searchDirectory(dx.node.id, { limit: 1 });
  assert.ok(page.nextCursor);
  const more = await ll.node.searchDirectory(dx.node.id, { limit: 1, cursor: page.nextCursor });
  assert.notEqual(page.cards[0]!.handle, more.cards[0]!.handle);
  const draft = { title: '小程序开发', type: 'talent' };
  const out = await ll.node.submitIntent(dx.node.id, 'll-a1', { ...draft, visibility: 'broadcast' });
  assert.ok(dx.platform.externalFeed.some((entry) => entry.intent.id === out.intent.id));
  await ll.node.submitIntent(dx.node.id, 'll-a1', draft, { intentId: out.intent.id });
  assert.ok(!dx.platform.externalFeed.some((entry) => entry.intent.id === out.intent.id));
  assert.equal(await ll.node.withdrawIntent(dx.node.id, out.intent.id), true);
  assert.equal(await ll.node.withdrawIntent(dx.node.id, out.intent.id), false);
});
