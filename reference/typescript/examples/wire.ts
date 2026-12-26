/**
 * Print a disposable signed HTTP exchange as JSON Lines, excluding headers and keys.
 * Each row pairs an actual JSON body with the name used by scripts/check-schemas.py.
 * Only run against the local, fictional members below.
 */
import assert from 'node:assert/strict';
import { startDemoNetwork } from './network.ts';

const routes: Record<string, [string | null, string]> = {
  'GET /.well-known/ainp.json': [null, 'manifest'],
  'POST /hello': ['HelloRequest', 'HelloResponse'],
  'POST /intents': ['SubmitIntentRequest', 'SubmitIntentResponse'],
  'DELETE /intents/:id': [null, 'WithdrawIntentResponse'],
  'GET /directory/cards': [null, 'DirectoryResponse'],
  'POST /channels': ['OpenChannelRequest', 'ChannelResponse'],
  'GET /channels/:id': [null, 'ChannelResponse'],
  'PATCH /channels/:id': ['UpdateChannelRequest', 'ChannelResponse'],
  'POST /channels/:id/messages': ['SendMessageRequest', 'SendMessageResponse'],
  'POST /feedback': ['FeedbackRequest', 'FeedbackResponse'],
};
const seen = new Set<string>();
const capture: typeof fetch = async (url, options) => {
  const path = new URL(String(url)).pathname
    .replace(/^(?:\/api)?\/ainp\/v1\//, '/')
    .replace(/^\/(intents|channels)\/[^/]+/, '/$1/:id');
  const route = (options?.method ?? 'GET') + ' ' + path;
  const pair = routes[route];
  assert.ok(pair, route);
  const [request, response] = pair;
  const result = await fetch(url, options);
  const write = (schema: string, body: unknown) => console.log(JSON.stringify({ route, schema, body }));
  if (request) write(request, JSON.parse(String(options?.body)));
  write(result.ok ? response : 'error', await result.clone().json());
  if (result.ok) seen.add(route);
  return result;
};

const net = await startDemoNetwork({ basePort: 7801, fetch: capture });
const a = net.duxinglu.node;
const b = net.agentMe.node;
try {
  await a.hello(b.id);
  await b.hello(a.id);
  const { intent, candidates } = await a.submitIntent(b.id, 'dx-u3', { type: 'financing', title: 'AI 种子轮' });
  const investor = candidates.find((c) => c.card.displayName === '陈总')!.card;
  await a.searchDirectory(b.id, { roles: ['investor'] });
  const ch = await a.openChannel('dx-u3', investor.handle, '方便聊一聊吗？', { intentId: intent.id });
  assert.equal(ch.state, 'pending');
  await assert.rejects(a.client.call(b.id, 'POST', '/channels/' + ch.id + '/messages', {
    message: { id: 'pending', channelId: ch.id, from: ch.from.handle, text: '等候中', sentAt: new Date().toISOString() },
  }), { code: 'channel_not_open' });
  await b.sendMessage(ch.id, 'll-a2', '可以，发我看看。');
  await a.client.call(b.id, 'GET', '/channels/' + ch.id);
  await a.sendMessage(ch.id, 'dx-u3', '好的，谢谢！');
  const at = new Date().toISOString();
  const events = [
    { id: 'reply-1', type: 'channel.replied' as const, at, channelId: ch.id },
    { type: 'channel.accepted' as const, at, channelId: ch.id },
  ];
  await a.sendFeedback(b.id, events);
  await a.sendFeedback(b.id, events);
  assert.equal(net.agentMe.platform.feedback.length, 1);
  await a.withdrawIntent(b.id, intent.id);
  await assert.rejects(a.client.call(b.id, 'POST', '/intents', { intent }), { code: 'conflict' });
  await a.closeChannel(ch.id, 'dx-u3');
  await assert.rejects(b.client.call(a.id, 'PATCH', '/channels/' + ch.id, { state: 'open' }), { code: 'conflict' });
  assert.deepEqual(seen, new Set(Object.keys(routes)));
} finally {
  await net.close();
}
