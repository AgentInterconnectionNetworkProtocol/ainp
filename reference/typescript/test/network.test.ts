import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { AinpError } from '../src/protocol/errors.ts';
import type { ErrorBody, Manifest } from '../src/protocol/types.ts';
import { signRequest } from '../src/crypto/signing.ts';
import { generateNodeKey } from '../src/crypto/keys.ts';
import { startDemoNetwork, type DemoNetwork } from '../examples/network.ts';

let net: DemoNetwork;

before(async () => {
  net = await startDemoNetwork({ basePort: 7301 });
  const all = [net.duxinglu, net.lianlian, net.opcCircle];
  for (const a of all) for (const b of all) if (a !== b) await a.node.hello(b.node.id);
});
after(() => net?.close());

test('manifest is served and self-consistent', async () => {
  const m = (await (await fetch(`${net.duxinglu.node.id}/.well-known/ainp.json`)).json()) as Manifest;
  assert.equal(m.ainp, '0.1');
  assert.equal(m.node, net.duxinglu.node.id);
  assert.equal(m.keys[0]!.alg, 'Ed25519');
  assert.ok(m.profiles.core && m.profiles.intent && m.profiles.channel);
});

test('intent → candidates: matching stays on the host and no PII crosses', async () => {
  const r = await net.lianlian.node.submitIntent(net.duxinglu.node.id, 'll-a1', {
    type: 'talent',
    title: '找微信小程序开发，做活动报名',
    tags: ['小程序'],
  });
  assert.ok(r.candidates.length > 0);
  assert.equal(r.candidates[0]!.card.displayName, '阿青');
  const wire = JSON.stringify(r);
  assert.ok(!wire.includes('13812345678'), 'phone leaked');
  assert.ok(!wire.includes('aqing_dev'), 'wechat leaked');
  assert.ok(!wire.includes('dx-u1'), 'internal member id leaked');
  assert.ok(!r.candidates.some((c) => c.card.displayName === '小满'), 'opted-out member was returned');
});

test('channel lifecycle with member consent, message relay and idempotent delivery', async () => {
  const { lianlian: ll, duxinglu: dx } = net;
  const dir = await dx.node.searchDirectory(ll.node.id, { roles: ['investor'] });
  const target = dir.cards.find((c) => c.displayName === '陈总')!;
  const ch = await dx.node.openChannel('dx-u3', target.handle, '您好，想请您看看我们的 BP');
  assert.equal(ch.state, 'pending');

  // Origin cannot push more messages before acceptance.
  await assert.rejects(dx.node.sendMessage(ch.id, 'dx-u3', 'ping'), (e: AinpError) => e.code === 'channel_not_open');

  // Host member replies → implicitly accepts.
  await ll.node.sendMessage(ch.id, 'll-a2', '可以，发来看看');
  const originView = (await dx.node.channels('dx-u3')).find((c) => c.id === ch.id)!;
  assert.equal(originView.state, 'open');
  assert.equal(dx.platform.inboxOf('dx-u3').at(-1)!.text, '可以，发来看看');

  await dx.node.sendMessage(ch.id, 'dx-u3', '已发送，谢谢！');
  const hostMsgs = await ll.node.messages(ch.id, 'll-a2');
  assert.deepEqual(hostMsgs.map((m) => m.direction), ['in', 'out', 'in']);

  // Same opener id on both sides.
  const originMsgs = await dx.node.messages(ch.id, 'dx-u3');
  assert.equal(originMsgs[0]!.id, hostMsgs[0]!.id);

  // Re-delivering the same message is a no-op.
  const dup = await dx.node.client.call<{ duplicate?: boolean }>(ll.node.id, 'POST', `/channels/${ch.id}/messages`, {
    message: { ...originMsgs.at(-1)!, direction: undefined, host: undefined },
  });
  assert.equal(dup.duplicate, true);

  await ll.node.closeChannel(ch.id, 'll-a2', 'done');
  await assert.rejects(dx.node.sendMessage(ch.id, 'dx-u3', 'more'), (e: AinpError) => e.code === 'channel_not_open');
});

test('declined channels stay closed', async () => {
  const { lianlian: ll, duxinglu: dx } = net;
  const dir = await dx.node.searchDirectory(ll.node.id, { q: 'seed' });
  const target = dir.cards.find((card) => card.displayName === 'Sophie');
  assert.ok(target);
  const ch = await dx.node.openChannel('dx-u2', target.handle, 'hello');
  await assert.rejects(ll.node.respondToChannel(ch.id, 'll-a2', 'declined'), { code: 'not_found' });
  assert.equal((await ll.node.channels('ll-a3')).find((c) => c.id === ch.id)?.state, 'pending');
  await ll.node.respondToChannel(ch.id, 'll-a3', 'declined');
  assert.equal((await dx.node.channels('dx-u2')).find((c) => c.id === ch.id)?.state, 'declined');
  await assert.rejects(dx.node.sendMessage(ch.id, 'dx-u2', 'follow-up'), { code: 'channel_not_open' });
  await assert.rejects(ll.node.sendMessage(ch.id, 'll-a3', 'late reply'), { code: 'channel_not_open' });
});

test('handles are pairwise: a handle issued to one peer is useless to another', async () => {
  const { lianlian: ll, duxinglu: dx, opcCircle: oc } = net;
  const r = await ll.node.submitIntent(dx.node.id, 'll-a1', { type: 'talent', title: '小程序开发' });
  const leaked = r.candidates[0]!.card.handle;
  await assert.rejects(oc.node.openChannel('oc-1', leaked, 'hi'), (e: AinpError) => e.code === 'handle_unknown');
});

test('requests with bad signatures, replays or spoofed handles are rejected', async () => {
  const { duxinglu: dx, lianlian: ll } = net;
  const url = `${dx.node.endpoint}/feedback`;
  const body = JSON.stringify({ events: [{ type: 'channel.replied', at: new Date().toISOString() }] });

  // Signed with a key that is not in 连连AI's manifest.
  const forged = signRequest(
    { method: 'POST', pathAndQuery: new URL(url).pathname, receiver: dx.node.id, sender: ll.node.id, body },
    { id: 'k-' + new Date().toISOString().slice(0, 10), privateKey: generateNodeKey().privateKey },
  );
  let res = await fetch(url, { method: 'POST', headers: { ...forged, 'content-type': 'application/json' }, body });
  assert.equal(res.status, 401);
  assert.equal(((await res.json()) as ErrorBody).error.code, 'unauthenticated');

  // No headers at all.
  res = await fetch(url, { method: 'POST', body });
  assert.equal(res.status, 401);

  // Requester handle that belongs to another node.
  await assert.rejects(
    ll.node.client.call(dx.node.id, 'POST', '/intents', {
      intent: {
        id: 'in_spoof',
        type: 'chat',
        title: 'hi',
        requester: { handle: 'h_aaaaaaaaaaaaaaaaaaaaaa@evil.example', displayName: 'x' },
        visibility: 'match_only',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      },
    }),
    (e: AinpError) => e.code === 'bad_request',
  );
});

test('optional profiles degrade gracefully', async () => {
  await assert.rejects(net.duxinglu.node.searchDirectory(net.opcCircle.node.id), (e: AinpError) => e.code === 'unsupported_profile');
});

test('feedback is delivered and peer stats track reply rates', async () => {
  const { lianlian: ll, duxinglu: dx } = net;
  await ll.node.sendFeedback(dx.node.id, [{ type: 'report.spam', at: new Date().toISOString(), note: 'test' }]);
  const peer = (await dx.node.peers()).find((p) => p.node === ll.node.id)!;
  assert.equal(peer.stats.reports, 1);
  const stats = await dx.node.peerStats();
  const toLl = stats.find((s) => s.node === ll.node.id)!;
  assert.ok(toLl.stats.channelsOpened >= 2);
  assert.ok(toLl.replyRate !== null && toLl.replyRate > 0 && toLl.replyRate < 1);
});

test('rate limits answer with retryAfter and exits', async () => {
  const { AinpNode } = await import('../src/node/node.ts');
  const { DemoPlatform } = await import('../examples/demo-platform.ts');
  const strict = new AinpNode({
    node: 'http://127.0.0.1:7399',
    name: 'strict',
    handleSecret: 's',
    adapter: new DemoPlatform('strict', [{ id: 'x', card: { displayName: 'X', canOffer: '小程序' } }]),
    allowInsecureLocalhost: true,
    rateLimits: { intents: 1 },
  });
  const server = await strict.listen(7399);
  try {
    const draft = { type: 'chat', title: '小程序' };
    await net.lianlian.node.submitIntent(strict.id, 'll-a1', draft);
    await assert.rejects(net.lianlian.node.submitIntent(strict.id, 'll-a1', draft), (e: AinpError) => {
      return e.code === 'rate_limited' && e.retryable && (e.retryAfter ?? 0) > 0 && (e.exits?.length ?? 0) > 0;
    });
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('allowlist peering requires acceptance', async () => {
  const { AinpNode } = await import('../src/node/node.ts');
  const { DemoPlatform } = await import('../examples/demo-platform.ts');
  const closed = new AinpNode({
    node: 'http://127.0.0.1:7398',
    name: 'closed',
    handleSecret: 's',
    adapter: new DemoPlatform('closed', []),
    allowInsecureLocalhost: true,
    policy: { peering: 'allowlist' },
    acceptPeer: (m) => m.name.startsWith('独行录'),
  });
  const server = await closed.listen(7398);
  try {
    assert.equal((await net.lianlian.node.hello(closed.id)).status, 'pending');
    await assert.rejects(
      net.lianlian.node.submitIntent(closed.id, 'll-a1', { type: 'chat', title: 'hi' }),
      (e: AinpError) => e.code === 'peer_not_allowed',
    );
    assert.equal((await net.duxinglu.node.hello(closed.id)).status, 'accepted');
    const r = await net.duxinglu.node.submitIntent(closed.id, 'dx-u1', { type: 'chat', title: 'hi' });
    assert.deepEqual(r.candidates, []);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
