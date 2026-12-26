import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { startDemoNetwork } from '../examples/network.ts';
import { ainpTools, MemoryStore, type Channel, type FeedbackEvent, type Message } from '../src/index.ts';

const post = { type: 'financing', title: 'AI 种子轮', visibility: 'broadcast' as const };

let port = 7811;
async function setup(t: TestContext, transport?: typeof fetch) {
  const net = await startDemoNetwork({ basePort: port, fetch: transport });
  port += 3; // Don't reuse a closed server's keep-alive connections.
  t.after(() => net.close());
  const { duxinglu: { node: a }, lianlian: { node: b, platform: inbox }, opcCircle: { node: c } } = net;
  await a.hello(b.id);
  const visible = (id: string) => inbox.externalFeed.some((r) => r.origin === a.id && r.intent.id === id);
  return { a, b, c, inbox, visible };
}

test('withdrawal survives repeated DELETE and a delayed POST, scoped to the origin', async (t) => {
  const { a, b, c, inbox, visible } = await setup(t);
  const { intent } = await a.submitIntent(b.id, 'dx-u3', post);
  assert.ok(visible(intent.id));
  assert.equal(await a.withdrawIntent(b.id, intent.id), true);
  assert.equal(await a.withdrawIntent(b.id, intent.id), false);
  await assert.rejects(a.client.call(b.id, 'POST', '/intents', { intent }), { code: 'conflict', status: 409 });
  assert.equal(await b.store.getInboundIntent(a.id, intent.id), null);
  await c.submitIntent(b.id, 'oc-1', post, { intentId: intent.id });
  assert.equal(visible(intent.id), false);
  assert.deepEqual(inbox.externalFeed.map((x) => x.origin), [c.id]);
});

test('a withdrawal that arrives before the first delivery also prevents publication', async (t) => {
  const { a, b, visible } = await setup(t);
  const intentId = 'out-of-order';
  assert.equal(await a.withdrawIntent(b.id, intentId), false);
  await assert.rejects(a.submitIntent(b.id, 'dx-u3', post, { intentId }), { code: 'conflict' });
  assert.equal(visible(intentId), false);
});

test('an older or tied broadcast cannot undo a newer match-only upsert', async (t) => {
  const { a, b, visible } = await setup(t);
  const { intent } = await a.submitIntent(b.id, 'dx-u3', post);
  const submit = (offset: number, visibility: 'match_only' | 'broadcast') =>
    a.client.call(b.id, 'POST', '/intents', {
      intent: { ...intent, visibility, createdAt: new Date(Date.parse(intent.createdAt) + offset).toISOString() },
    });
  await submit(10, 'match_only');
  for (const delta of [0, 10]) {
    await assert.rejects(submit(delta, 'broadcast'), { code: 'conflict' });
    assert.equal(visible(intent.id), false);
  }
  await submit(20, 'broadcast');
  assert.ok(visible(intent.id));
  assert.equal((await b.store.getPeer(a.id))?.stats.intentsReceived, 1);
});

test('MCP preserves request and message ids across lost receipts', async (t) => {
  let lose: string | undefined;
  const { a, b, inbox } = await setup(t, async (url, opts) => {
    const res = await fetch(url, opts);
    if (lose && res.ok && new URL(String(url)).pathname.endsWith(lose)) {
      lose = undefined;
      await res.arrayBuffer();
      throw new Error('simulated lost receipt after delivery');
    }
    return res;
  });
  const tools = ainpTools(a, 'dx-u3');
  const tool = (name: string) => tools.find((entry) => entry.name === 'ainp_' + name)!;
  const { cards } = await tool('browse_directory').run({ peer: b.id }) as { cards: { handle: string; displayName: string }[] };
  const handle = cards.find((card) => card.displayName === '陈总')!.handle;
  const open = () => tool('open_channel').run({ handle, opener: '请问方便吗？', requestId: 'intro-1' }) as Promise<Channel>;
  lose = '/channels';
  await assert.rejects(open(), { retryable: true });
  const ch = await open();
  assert.equal((await open()).id, ch.id);
  assert.equal(inbox.inboxOf('ll-a2').filter((e) => e.kind === 'channel_request').length, 1);
  await b.respondToChannel(ch.id, 'll-a2', 'open');
  const send = (text = '明天方便沟通吗？') =>
    tool('send_message').run({ channelId: ch.id, text, messageId: 'reply-1' }) as Promise<Message>;
  lose = '/messages';
  await assert.rejects(send(), { retryable: true });
  assert.equal((await send()).id, 'reply-1');
  await assert.rejects(send('另一条消息'), { code: 'conflict' });
  assert.equal(inbox.inboxOf('ll-a2').filter((e) => e.kind === 'message').length, 1);
  assert.equal((await b.messages(ch.id, 'll-a2')).length, 2);
});

test('feedback deduplicates within and across batches while acknowledging all entries', async (t) => {
  const { a, b, c, inbox } = await setup(t);
  const at = new Date().toISOString();
  const events: FeedbackEvent[] = [
    { type: 'deal.completed', id: 'paid-1', at },
    { type: 'report.spam', at, intentId: 'one' },
  ];
  const batch = { events: [...events, ...events] };
  const submit = () => a.client.call(b.id, 'POST', '/feedback', batch);
  assert.deepEqual(await Promise.all([submit(), submit()]), [{ accepted: 4 }, { accepted: 4 }]);
  await a.sendFeedback(b.id, [{ ...events[0]!, at: new Date(Date.parse(at) + 1).toISOString() }, { ...events[1]!, note: 'retry' }]);
  assert.equal((await b.store.getPeer(a.id))!.stats.reports, 1);
  assert.deepEqual(inbox.feedback, [{ peer: a.id, events }]);
  await a.sendFeedback(b.id, [{ ...events[1]!, intentId: 'two' }, ...events]);
  assert.equal((await b.store.getPeer(a.id))!.stats.reports, 2);
  assert.equal(inbox.feedback.at(-1)?.events.length, 1);
  assert.ok(b.store instanceof MemoryStore);
  assert.equal(b.store.feedback.length, 3);
  assert.deepEqual(await b.store.addFeedback(c.id, events), events); // IDs are scoped to each peer.
  for (const id of ['', ' ', null, 123, '字'.repeat(129)]) {
    await assert.rejects(a.client.call(b.id, 'POST', '/feedback', { events: [{ type: 'report.spam', at, id }] }), { code: 'bad_request' });
  }
});

test('shortening a post cannot shorten protection against a delayed, longer-lived version', async (t) => {
  const { a, b, visible } = await setup(t);
  const hour = 3600_000;
  const now = Date.now();
  const original = await a.submitIntent(b.id, 'dx-u3', { ...post, ttlHours: 120 });
  const { intent } = original;
  await a.submitIntent(b.id, 'dx-u3', { ...post, visibility: 'match_only', ttlHours: 1 }, { intentId: intent.id });
  assert.equal(await a.withdrawIntent(b.id, intent.id), true);
  assert.equal(await a.withdrawIntent(b.id, intent.id), false);
  const short = await a.submitIntent(b.id, 'dx-u3', { ...post, ttlHours: 1 });
  await a.withdrawIntent(b.id, short.intent.id);
  const marker = (id: string) => b.store.isIntentWithdrawn(a.id, id);
  let clock = now + 23 * hour;
  t.mock.method(Date, 'now', () => clock);
  assert.equal(await marker(short.intent.id), true);
  clock = now + 100 * hour;
  assert.equal(await marker(short.intent.id), false);
  assert.equal(await marker(intent.id), true);
  await assert.rejects(a.client.call(b.id, 'POST', '/intents', { intent }), { code: 'conflict' });
  assert.ok(!visible(intent.id));
  clock = Date.parse(intent.expiresAt);
  assert.equal(await marker(intent.id), false);
});

test('a shorter match-only update expiring does not revive the original broadcast', async (t) => {
  const { a, b, visible } = await setup(t);
  const { intent } = await a.submitIntent(b.id, 'dx-u3', post);
  await a.submitIntent(b.id, 'dx-u3', { ...post, visibility: 'match_only', ttlHours: 1 }, { intentId: intent.id });
  const later = Date.now() + 2 * 3600_000;
  t.mock.method(Date, 'now', () => later);
  assert.deepEqual(await b.store.listInboundIntents(), []);
  await assert.rejects(a.client.call(b.id, 'POST', '/intents', { intent }), { code: 'conflict' });
  assert.ok(!visible(intent.id));
});
