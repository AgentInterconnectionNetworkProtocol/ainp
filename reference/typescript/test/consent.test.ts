import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startDemoNetwork, type DemoNetwork } from '../examples/network.ts';

let net: DemoNetwork;
before(async () => {
  net = await startDemoNetwork({ basePort: 7501 });
  await net.duxinglu.node.hello(net.lianlian.node.id);
  await net.lianlian.node.hello(net.duxinglu.node.id);
});
after(async () => net?.close());

test('fan-out removes contacts from the shared intent and requester, leaving the local originals intact', async () => {
  const { duxinglu: dx, lianlian: ll } = net;
  const phone = '13812345678';
  const email = 'hello@example.com';
  const card = {
    displayName: 'Contributor',
    roles: [email],
    tags: [phone],
    location: { city: phone, district: 'private district' },
    verified: { phone: true, organization: email, internalId: 'private verification' },
    avatarUrl: 'https://example.com/photo.png',
    profileUrl: 'https://example.com/u/hello%40example.com',
  };
  dx.platform.members.set('author', { id: 'author', discoverable: true, card });
  const draft = {
    type: 'talent',
    title: '小程序开发 ' + phone,
    detail: email,
    tags: ['开发', phone],
    location: { region: email, country: 'CN', remote: false },
    extensions: { 'x-demo': { notes: [phone, email, '110101199003071234'], count: 3 } },
  };
  const result = await dx.node.broadcastIntent('author', draft, { peers: [ll.node.id] });
  assert.equal(result.results[0]?.error, undefined);
  const received = await ll.node.store.getInboundIntent(dx.node.id, result.intent.id);
  assert.ok(received);
  assert.doesNotMatch(JSON.stringify([result, received]), /13812345678|example\.com\/u|hello@|private |110101199003071234/);
  assert.equal(received.title, '小程序开发 [phone hidden]');
  assert.equal(received.detail, '[email hidden]');
  assert.deepEqual(received.location, { region: '[email hidden]', country: 'CN', remote: false });
  assert.deepEqual(received.requester.verified, { phone: true, organization: '[email hidden]' });
  assert.equal(received.requester.avatarUrl, card.avatarUrl);
  assert.deepEqual(received.extensions?.['x-demo'], { notes: ['[phone hidden]', '[email hidden]', '[id hidden]'], count: 3 });
  assert.equal(card.tags[0], phone);
  assert.equal(draft.extensions['x-demo'].notes[1], email);
});

test('an invalid reply leaves both sides pending until the recipient sends a valid message', async () => {
  const { duxinglu: dx, lianlian: ll } = net;
  const { cards } = await dx.node.searchDirectory(ll.node.id, { roles: ['investor'] });
  const target = cards.find((c) => c.displayName === '陈总')!;
  const ch = await dx.node.openChannel('dx-u3', target.handle, '请问方便聊一下吗？');
  for (const invalid of ['  ', '文'.repeat(4001)]) {
    await assert.rejects(ll.node.sendMessage(ch.id, 'll-a2', invalid), { code: 'bad_request' });
    for (const { node } of [ll, dx]) {
      assert.equal((await node.store.getChannel(ch.id))?.state, 'pending');
      assert.equal((await node.store.listMessages(ch.id)).length, 1);
    }
  }
  const text = '可以，请发到 hello@example.com';
  await ll.node.sendMessage(ch.id, 'll-a2', text);
  assert.equal((await dx.node.store.getChannel(ch.id))?.state, 'open');
  assert.equal(dx.platform.inboxOf('dx-u3').at(-1)?.text, text);
});

test('matching and directory require separate permission, and a saved handle cannot override a block or opt-out', async () => {
  const { duxinglu: dx, lianlian: ll } = net;
  const id = 'directory-only';
  const name = 'Zircon';
  ll.platform.members.set(id, { id, card: { displayName: name, canOffer: 'zircon' }, inDirectory: true });
  const target = ll.platform.members.get(id)!;
  const { cards } = await dx.node.searchDirectory(ll.node.id, { q: 'zircon' });
  const handle = cards.find((c) => c.displayName === name)!.handle;
  const draft = { type: 'chat', title: 'zircon' };
  const first = await dx.node.submitIntent(ll.node.id, 'dx-u2', draft);
  assert.equal(first.candidates.length, 0);
  target.blockedHandles = [first.intent.requester.handle];
  const contact = () => dx.node.openChannel('dx-u2', handle, 'hello');
  await assert.rejects(contact(), { code: 'member_unavailable' });
  target.blockedHandles = [];
  target.inDirectory = false;
  await assert.rejects(contact(), { code: 'member_unavailable' });
  assert.equal(ll.platform.inboxOf(id).length, 0);
  target.discoverable = true;
  assert.deepEqual((await dx.node.searchDirectory(ll.node.id, { q: 'zircon' })).cards, []);
  const next = await dx.node.submitIntent(ll.node.id, 'dx-u2', draft);
  assert.equal(next.candidates[0]?.card.handle, handle);
  assert.equal((await contact()).state, 'pending');
  assert.equal(ll.platform.inboxOf(id).length, 1);
});

test('a broadcast is shown once, disappears on withdrawal or expiry, and keeps existing conversations', async () => {
  const { duxinglu: dx, lianlian: ll } = net;
  const draft = { type: 'talent', title: '微信小程序开发', visibility: 'broadcast' as const };
  const { intent, candidates } = await ll.node.submitIntent(dx.node.id, 'll-a1', draft);
  await ll.node.submitIntent(dx.node.id, 'll-a1', draft, { intentId: intent.id });
  const listed = () => dx.platform.externalFeed.filter((r) => r.origin === ll.node.id && r.intent.id === intent.id);
  assert.equal(listed().length, 1);
  const ch = await ll.node.openChannel('ll-a1', candidates[0]!.card.handle, 'hello', { intentId: intent.id });
  assert.equal(await ll.node.withdrawIntent(dx.node.id, intent.id), true);
  assert.equal(listed().length, 0);
  assert.equal(await dx.node.store.getInboundIntent(ll.node.id, intent.id), null);
  await ll.node.sendMessage(ch.id, 'll-a1', '请继续沟通');
  assert.equal((await dx.node.store.listMessages(ch.id)).at(-1)?.text, '请继续沟通');
  // A delayed feed refresh must not make an expired intent visible.
  await dx.platform.onIntentBroadcast({ origin: ll.node.id, intent: { ...intent, expiresAt: new Date(0).toISOString() } });
  assert.equal(listed().length, 0);
});
