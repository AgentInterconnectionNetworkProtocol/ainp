import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  AinpError, AinpNode, MANIFEST_PATH, ainpTools, listAinpTools, type Channel, type IntentDraft,
} from '../../src/index.ts';
import { DemoPlatform } from '../demo-platform.ts';
import { AgentMeAdapter } from './agentme.ts';
import { basic, checkHello, checkManifest, loopback, type Report } from './common.ts';
import { agentMeRows, assertPublicPayload, chen, duxingluDraft, duxingluPilot, lin, post } from './fixtures.ts';

type Side = {
  node: AinpNode;
  adapter: AgentMeAdapter | DemoPlatform;
  member: string;
};

/** The transport is real HTTP, restricted to this run's ephemeral listeners. */
class LocalWire {
  readonly targets = new Set<string>();
  readonly lookups = new Map<string, number>();
  requests = 0;
  responses = 0;
  lost = 0;
  privatePayloads = 0;
  loseNext?: '/channels' | '/messages';
  beforeAcceptanceAck?: () => Promise<void>;

  #inspect(body: string) {
    try { assertPublicPayload(body); }
    catch (error) { this.privatePayloads++; throw error; }
  }

  readonly fetch: typeof fetch = async (url, init) => {
    const { origin, pathname } = new URL(String(url));
    assert.ok(this.targets.has(origin));
    if (pathname === MANIFEST_PATH) this.lookups.set(origin, (this.lookups.get(origin) ?? 0) + 1);
    if (init?.body) {
      this.#inspect(String(init.body));
      this.requests++;
    }
    const response = await fetch(url, { ...init, redirect: 'error' });
    this.#inspect(await response.clone().text());
    this.responses++;
    if (response.ok && this.loseNext && init?.method === 'POST' && pathname.endsWith(this.loseNext)) {
      this.loseNext = undefined;
      this.lost++;
      await response.arrayBuffer();
      throw new Error('simulated lost receipt');
    }
    if (response.ok && init?.method === 'PATCH' && JSON.parse(String(init.body)).state === 'open') {
      const callback = this.beforeAcceptanceAck;
      this.beforeAcceptanceAck = undefined;
      await callback?.();
    }
    return response;
  };
}

async function sync(side: Side, channel: Channel) {
  if (side.adapter instanceof AgentMeAdapter) await side.adapter.syncLocal(side.node, channel.id, side.member);
}

function send(side: Side, ch: Channel, text: string, messageId: string) {
  const { adapter, member, node } = side;
  if (adapter instanceof AgentMeAdapter) {
    return adapter.sendApproved(node, ch, {
      negotiation_id: adapter.binding(ch)!.negotiation.id, sender_id: member,
      content: text, visible_to: null, recalled_at: null,
    }, { memberId: member, text, messageId });
  }
  return node.sendMessage(ch.id, member, text, { messageId });
}

async function checkStates(a: Side, b: Side, ch: Channel, expected: Channel['state']) {
  for (const side of [a, b]) {
    assert.equal((await side.node.store.getChannel(ch.id))?.state, expected);
    if (side.adapter instanceof AgentMeAdapter) assert.equal(side.adapter.binding(ch)?.state, expected);
  }
}

function checkInbox(side: Side, ch: Channel, expected: string[]) {
  const adapter = side.adapter;
  if (adapter instanceof AgentMeAdapter) {
    const id = adapter.binding(ch)!.negotiation.id;
    const rows = adapter.rows.negotiation_messages.filter((m) =>
      m.negotiation_id === id && m.sender_id !== side.member && m.visible_to === null && m.recalled_at === null);
    assert.deepEqual(rows.map((r) => r.content), expected);
  } else {
    const items = adapter.inboxOf(side.member).filter((i) => i.channelId === ch.id && i.kind !== 'channel_state');
    assert.deepEqual(items.map((i) => i.text), expected);
  }
}

function setConsent({ adapter, member }: Side, status: 'withdrawn' | 'blocked' | 'available', requester: string) {
  const blocked = status === 'blocked' ? [requester] : [];
  if (adapter instanceof AgentMeAdapter) {
    if (status === 'withdrawn') adapter.optedIn.delete(member);
    else adapter.optedIn.add(member);
    adapter.blocks.set(member, new Set(blocked));
  } else {
    const profile = adapter.members.get(member)!;
    profile.discoverable = status !== 'withdrawn';
    profile.blockedHandles = blocked;
  }
}

async function exercise(
  report: Report, wire: LocalWire, prefix: string, origin: Side, host: Side,
  draft: IntentDraft, expectedName: string, third: AinpNode,
) {
  const a = origin.node, b = host.node;
  const step = <T>(name: string, run: () => Promise<T>) => report.check(prefix + '.' + name, run);
  const visible = (id: string) => host.adapter.externalFeed.some((e) => e.origin === a.id && e.intent.id === id);
  const conflict = { code: 'conflict', status: 409 };
  const closed = { code: 'channel_not_open', status: 409 };
  const stats = async () => (await a.peerStats()).find((p) => p.node === b.id)!;

  await step('basic_only', async () => {
    assert.equal((await stats()).replyRate, null);
    const tools = ainpTools(a, origin.member);
    const browse = 'ainp_browse_directory';
    assert.ok(!(await listAinpTools(tools)).some((t) => t.name === browse));
    await assert.rejects(tools.find((t) => t.name === browse)!.run({ peer: b.id }), (err) =>
      err instanceof AinpError && err.code === 'unsupported_profile' && err.exits?.[0]?.action === 'ainp_find_people');
    await assert.rejects(a.sendFeedback(b.id, [{ type: 'channel.replied', at: new Date().toISOString() }]),
      { code: 'unsupported_profile' });
  });

  await step('visibility_and_expiry', async () => {
    const { intent } = await a.submitIntent(b.id, origin.member, draft);
    assert.ok(visible(intent.id));
    await a.submitIntent(b.id, origin.member, { ...draft, visibility: 'match_only' }, { intentId: intent.id });
    assert.equal(visible(intent.id), false);
    await assert.rejects(a.client.call(b.id, 'POST', '/intents', { intent }), conflict);
    assert.equal(visible(intent.id), false);
    assert.ok(await a.withdrawIntent(b.id, intent.id));
    const expiring = await a.submitIntent(b.id, origin.member, draft);
    assert.ok(visible(expiring.intentId));
    assert.equal(host.adapter.activeBroadcasts(Date.parse(expiring.expiresAt) - 1).length, 1);
    assert.equal(host.adapter.activeBroadcasts(Date.parse(expiring.expiresAt)).length, 0);
    assert.ok(visible(expiring.intentId));
    await a.withdrawIntent(b.id, expiring.intentId);
  });

  const { intent, candidate } = await step('match', async () => {
    const { intent, candidates } = await a.submitIntent(b.id, origin.member, draft);
    assert.ok(visible(intent.id));
    assert.deepEqual(candidates.map((c) => c.card.displayName), [expectedName]);
    assert.ok(candidates[0]!.card.canOffer);
    return { intent, candidate: candidates[0]!.card };
  });
  const opener = '联调测试，方便沟通一下吗？';
  const invite = (requestId: string = randomUUID()) =>
    a.openChannel(origin.member, candidate.handle, opener, {
      intentId: visible(intent.id) ? intent.id : undefined, requestId, remoteCard: candidate,
    });

  await step('consent_and_handle_isolation', async () => {
    const before = wire.responses;
    await assert.rejects(third.openChannel('third', candidate.handle, opener), { code: 'handle_unknown', status: 404 });
    assert.ok(wire.responses > before); // It was the host that rejected this otherwise approved peer.
    for (const status of ['withdrawn', 'blocked'] as const) {
      setConsent(host, status, intent.requester.handle);
      await assert.rejects(invite(), { code: 'member_unavailable', status: 410 });
    }
    setConsent(host, 'available', intent.requester.handle);
    assert.equal((await b.channels(host.member)).length, 0);
  });

  const ch = await step('pending_and_opener_retry', async () => {
    const requestId = randomUUID();
    wire.loseNext = '/channels';
    await assert.rejects(invite(requestId), { code: 'internal', retryable: true });
    const ch = await invite(requestId);
    await sync(origin, ch);
    assert.equal((await invite(requestId)).id, ch.id);
    assert.equal((await b.channels(host.member)).length, 1);
    checkInbox(host, ch, [opener]);
    await assert.rejects(a.sendMessage(ch.id, origin.member, '提前追发'), closed);
    await assert.rejects(b.sendMessage(ch.id, host.member, ' '), { code: 'bad_request' });
    await checkStates(origin, host, ch, 'pending');
    return ch;
  });

  await step('accept_and_withdraw', async () => {
    await b.respondToChannel(ch.id, host.member, 'open');
    await sync(host, ch);
    assert.equal(await a.withdrawIntent(b.id, intent.id), true);
    assert.equal(await a.withdrawIntent(b.id, intent.id), false);
    await assert.rejects(a.client.call(b.id, 'POST', '/intents', { intent }), conflict);
    assert.equal(visible(intent.id), false);
    assert.equal(await b.store.getInboundIntent(a.id, intent.id), null);
    await checkStates(origin, host, ch, 'open');
  });

  await step('owner_only_rows_stay_local', async () => {
    const side = origin.adapter instanceof AgentMeAdapter ? origin : host;
    const am = side.adapter;
    assert.ok(am instanceof AgentMeAdapter);
    const composed = {
      negotiation_id: am.binding(ch)!.negotiation.id, sender_id: side.member,
      content: 'PRIVATE-LOCAL-MESSAGE', visible_to: null, recalled_at: null,
    };
    const before = wire.requests;
    const approval = { memberId: side.member, text: composed.content, messageId: randomUUID() };
    for (const invalid of [
      { visible_to: side.member }, { recalled_at: new Date() }, { sender_id: null },
      { content: 'PRIVATE-EDIT' }, { negotiation_id: 'another conversation' },
    ]) {
      await assert.rejects(am.sendApproved(side.node, ch, { ...composed, ...invalid }, approval),
        { code: 'content_rejected' });
    }
    assert.equal(wire.requests, before);
  });

  await step('message_retry_and_reply', async () => {
    const messageId = randomUUID() + randomUUID(); // longer than client_message_id
    const reply = '可以，具体需要什么？', followUp = '我们先对齐一下排期。';
    wire.loseNext = '/messages';
    await assert.rejects(send(host, ch, reply, messageId), { code: 'internal', retryable: true });
    assert.equal((await send(host, ch, reply, messageId)).id, messageId);
    await assert.rejects(b.sendMessage(ch.id, host.member, '不同内容', { messageId }), conflict);
    await send(origin, ch, followUp, randomUUID());
    checkInbox(host, ch, [opener, followUp]);
    checkInbox(origin, ch, [reply]);
    for (const side of [origin, host]) {
      const expected = [opener, reply, followUp];
      assert.deepEqual((await side.node.messages(ch.id, side.member)).map((m) => m.text), expected);
      if (side.adapter instanceof AgentMeAdapter) {
        const id = side.adapter.binding(ch)!.negotiation.id;
        const rows = side.adapter.rows.negotiation_messages.filter((m) => m.negotiation_id === id);
        assert.deepEqual(rows.map((r) => r.content), expected);
        assert.ok(rows.every((r) => r.client_message_id?.length === 64 && r.sender_id));
      }
    }
    assert.equal((await stats()).replyRate, 1);
  });

  await step('closed_and_declined', async () => {
    await a.closeChannel(ch.id, origin.member);
    await sync(origin, ch);
    await checkStates(origin, host, ch, 'closed');
    const declined = await invite();
    await sync(origin, declined);
    await b.respondToChannel(declined.id, host.member, 'declined');
    await sync(host, declined);
    await checkStates(origin, host, declined, 'declined');
    for (const { id } of [ch, declined]) {
      await assert.rejects(b.sendMessage(id, host.member, '不能送达'), closed);
      await assert.rejects(a.sendMessage(id, origin.member, '不能送达'), closed);
      await assert.rejects(b.client.call(a.id, 'PATCH', '/channels/' + id, { state: 'open' }), conflict);
    }
  });

  await step('close_before_acceptance_ack', async () => {
    const pending = await invite();
    await sync(origin, pending);
    // Interleave after the origin committed acceptance but before the host sees that response.
    wire.beforeAcceptanceAck = async () => {
      await a.closeChannel(pending.id, origin.member);
      await sync(origin, pending);
    };
    assert.equal((await b.respondToChannel(pending.id, host.member, 'open')).state, 'closed');
    assert.equal(wire.beforeAcceptanceAck, undefined);
    await sync(host, pending);
    await checkStates(origin, host, pending, 'closed');
  });

  await step('statistics', async () => {
    const { stats: counts, replyRate } = await stats();
    assert.equal(counts.channelsOpened, 3);
    assert.equal(counts.channelsReplied, 1);
    assert.equal(replyRate, 1 / 3);
    assert.equal(counts.candidatesReceived, 4);
    report.metrics[prefix + '.candidatesReceived'] = counts.candidatesReceived;
    report.metrics[prefix + '.channelsOpened'] = counts.channelsOpened;
    report.metrics[prefix + '.channelsReplied'] = counts.channelsReplied;
    report.metrics[prefix + '.replyRate'] = replyRate;
  });
}

export async function runLocal(report: Report) {
  const listeners: Awaited<ReturnType<typeof loopback>>[] = [];
  const wire = new LocalWire();
  async function bind() {
    const listener = await loopback();
    listeners.push(listener);
    wire.targets.add(listener.origin);
    return listener;
  }
  try {
    const [am, dx, control] = await report.check('loopback', async () => [await bind(), await bind(), await bind()] as const);
    const adapter = new AgentMeAdapter(agentMeRows(), am.origin, [lin, chen]);
    const duxinglu = duxingluPilot();
    const optIn = new Set([am.origin, dx.origin]);
    const start = (listener: typeof am, name: string, platform: Side['adapter'], path: string) => {
      const node = new AinpNode({
        ...basic, node: listener.origin, name, endpoint: listener.origin + path, adapter: platform,
        handleSecret: randomBytes(32).toString('hex'), allowInsecureLocalhost: true, fetch: wire.fetch,
        acceptPeer: (m) => optIn.has(m.node) && m.node !== listener.origin,
      });
      listener.mount(node.handler);
      return node;
    };
    const a = start(am, 'AgentMe (连连AI)', adapter, '/api/ainp/v1');
    const b = start(dx, '独行录', duxinglu, '/ainp/v1');
    const third = start(control, 'control', new DemoPlatform('control', [
      { id: 'third', discoverable: true, card: { displayName: '对照成员' } },
    ]), '/ainp/v1');

    await report.check('allowlist_before_discovery', async () => {
      const body = { intent: {
        ...duxingluDraft({ type: 'GIG', title: '测试接入授权' }), id: randomUUID(),
        requester: { displayName: '对照成员', handle: 'h_control@' + new URL(third.id).host },
        createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString(),
      } };
      for (const node of [a, b]) {
        await assert.rejects(third.client.call(node.id, 'POST', '/intents', body), { code: 'peer_not_allowed', status: 403 });
      }
      assert.equal(wire.lookups.get(third.id) ?? 0, 0);
      assert.equal((await third.hello(a.id)).status, 'pending');
      await assert.rejects(third.client.call(a.id, 'POST', '/intents', body), { code: 'peer_not_allowed' });
    });
    await report.check('bilateral_hello', async () => {
      for (const [origin, host] of [[a, b], [b, a]] as const) {
        const manifest = await origin.client.getManifest(host.id);
        checkManifest(manifest, host.endpoint);
        assert.equal(manifest.policy.peering, basic.policy.peering);
        assert.equal(manifest.policy.channelAcceptance, basic.policy.channelAcceptance);
        const hello = await origin.hello(host.id);
        checkHello(hello);
        assert.deepEqual(Object.keys(hello.profiles).sort(), ['channel', 'core', 'intent']);
      }
      // Grant this test node access only now. Reuse must fail specifically because of the pairwise handle.
      optIn.add(control.origin);
      checkHello(await third.hello(a.id));
      checkHello(await third.hello(b.id));
    });

    await exercise(report, wire, 'agentme_to_duxinglu',
      { node: a, adapter, member: lin }, { node: b, adapter: duxinglu, member: 'dx-u1' },
      adapter.draft(lin, post, 'broadcast'), '阿青', third);
    await exercise(report, wire, 'duxinglu_to_agentme',
      { node: b, adapter: duxinglu, member: 'dx-u3' }, { node: a, adapter, member: chen },
      { ...duxingluDraft({ type: 'FINANCING', title: '寻找 AI 种子轮融资' }), visibility: 'broadcast' }, '陈总', third);

    await report.check('agentme_rows', () => {
      assert.equal(adapter.rows.negotiations.length, 6);
      assert.equal(adapter.rows.negotiation_messages.length, 10);
      const deals = adapter.rows.negotiations.filter((r) => r.status === 'completed').length;
      assert.equal(deals, 0);
      report.metrics.agentMeConfirmedDeals = deals;
    });
    await report.check('wire_privacy', () => {
      assert.ok(wire.requests > 0 && wire.responses >= wire.requests);
      assert.equal(wire.privatePayloads, 0);
      assert.equal(wire.lost, 4);
      report.metrics.lostReceipts = wire.lost;
      report.metrics.requestBodies = wire.requests;
      report.metrics.responseBodies = wire.responses;
      report.metrics.privateMarkerHits = wire.privatePayloads;
    });
  } finally {
    await Promise.all(listeners.map((listener) => listener.close()));
  }
}
