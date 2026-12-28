/**
 * End-to-end walkthrough of AINP v0.1 between three local platforms.
 *
 *   node examples/demo.ts
 *
 * 1. Peering: every node says hello to the others.
 * 2. Intent: a member of AgentMe (连连AI) posts a need. 独行录 and OPC 圈 match it locally
 *    and return pseudonymous candidates without phone numbers or WeChat IDs.
 * 3. Channel: the member contacts the top candidate and 独行录 relays messages both ways.
 * 4. Directory: a 独行录 founder browses the opt-in investor directory on AgentMe (连连AI).
 *    The investor must consent before the channel opens.
 * 5. Feedback & peer quality: reply rates per peer, the signal that lets the network reward
 *    platforms whose members actually answer.
 */
import assert from 'node:assert/strict';
import { startDemoNetwork } from './network.ts';

const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const step = (n: number, s: string) => console.log(`\n${bold(`── ${n}. ${s}`)}`);

const net = await startDemoNetwork();
const { duxinglu: dx, agentMe: ll, opcCircle: oc } = net;

try {
  step(1, 'Peering / 互相握手');
  for (const [a, b] of [[dx, ll], [ll, dx], [dx, oc], [oc, dx], [ll, oc], [oc, ll]] as const) {
    const r = await a.node.hello(b.node.id);
    assert.equal(r.status, 'accepted');
    console.log(`  ${a.node.manifest().name} → ${b.node.manifest().name}: ${r.status} ${dim(JSON.stringify(r.profiles))}`);
  }

  step(2, 'Intent / AgentMe（连连AI）用户发需求，全网匹配');
  const lin = 'll-a1';
  const broadcast = await ll.node.broadcastIntent(lin, {
    type: 'talent',
    title: '找能做微信小程序的开发者，给 OPC 社区做活动报名系统',
    detail: '需要报名、签到、支付，一个月内上线',
    tags: ['小程序', '活动报名', '支付'],
    visibility: 'broadcast',
  }, { maxCandidates: 3 });
  for (const r of broadcast.results) {
    assert.equal(r.error, undefined);
    const name = (await ll.node.peers()).find((p) => p.node === r.peer)?.manifest.name;
    assert.ok(r.candidates);
    console.log(`  ${bold(name ?? r.peer)}: ${r.candidates.length} candidates`);
    for (const c of r.candidates) {
      console.log(`    • ${c.card.displayName}  score=${c.score}  ${dim(c.card.handle)}`);
      console.log(`      ${dim((c.reasons ?? []).join('; '))}`);
      if (c.card.bio) console.log(`      bio: ${c.card.bio}`);
    }
  }
  console.log(dim(`  (独行录 external feed now shows ${dx.platform.externalFeed.length} broadcast intent from AgentMe (连连AI))`));

  step(3, 'Channel / 建立通道，跨平台聊天');
  const fromDx = broadcast.results.find((r) => r.peer === dx.node.id)!.candidates!;
  const top = fromDx[0]!;
  const channel = await ll.node.openChannel(lin, top.card.handle, '你好！我在 AgentMe（连连AI）上做 OPC 社区，想做一个活动报名小程序，方便聊聊吗？', {
    intentId: broadcast.intent.id,
    remoteCard: top.card,
  });
  console.log(`  channel ${dim(channel.id)} state=${channel.state} (独行录 policy: auto-open)`);

  const aqing = dx.platform.inboxOf('dx-u1').at(-1)!;
  console.log(`  [独行录 inbox] 阿青 ← ${aqing.from}: ${aqing.text}`);
  await dx.node.sendMessage(channel.id, 'dx-u1', '可以！报名+签到+支付我做过很多，两周能出第一版。');
  console.log(`  [AgentMe (连连AI) inbox] 林一 ← ${ll.platform.inboxOf(lin).at(-1)!.from}: ${ll.platform.inboxOf(lin).at(-1)!.text}`);
  await ll.node.sendMessage(channel.id, lin, '太好了，周三下午线上对一下需求？');
  console.log(`  [独行录 inbox] 阿青 ← ${dx.platform.inboxOf('dx-u1').at(-1)!.text}`);

  // 林一 also pings the OPC 圈 candidate, who never answers.
  const fromOc = broadcast.results.find((r) => r.peer === oc.node.id)?.candidates ?? [];
  if (fromOc[0]) await ll.node.openChannel(lin, fromOc[0].card.handle, '你好，方便聊聊小程序项目吗？', { intentId: broadcast.intent.id });

  step(4, 'Directory / 独行录用户浏览 AgentMe（连连AI）的投资人名录');
  const zhou = 'dx-u3';
  const dir = await dx.node.searchDirectory(ll.node.id, { roles: ['investor'], q: 'AI 种子轮' });
  for (const c of dir.cards) console.log(`  • ${c.displayName} — ${c.headline}  ${dim(c.handle)}`);
  const investor = dir.cards.find((card) => card.displayName === '陈总');
  assert.ok(investor);
  const ask = await dx.node.openChannel(zhou, investor.handle, '陈总好，我在做 AI 写作 SaaS，种子轮融资中，想请您看看 BP。', { remoteCard: investor });
  console.log(`  channel ${dim(ask.id)} state=${ask.state} (AgentMe (连连AI) policy: member consent)`);
  const req = ll.platform.inboxOf('ll-a2').at(-1)!;
  console.log(`  [AgentMe (连连AI) inbox] 陈总 ← request from ${req.from}: ${req.text}`);
  await ll.node.respondToChannel(ask.id, 'll-a2', 'open');
  console.log(`  陈总 accepted → 独行录 sees state=${(await dx.node.channels(zhou)).find((c) => c.id === ask.id)!.state}`);
  await ll.node.sendMessage(ask.id, 'll-a2', '发我看看，AI 应用正是我们关注的方向。');
  console.log(`  [独行录 inbox] 周舟 ← ${dx.platform.inboxOf(zhou).at(-1)!.text}`);

  step(5, 'Feedback & peer quality / 各节点的回复率');
  await ll.node.sendFeedback(dx.node.id, [
    { type: 'channel.replied', channelId: channel.id, intentId: broadcast.intent.id, at: new Date().toISOString() },
  ]);
  console.log(`  独行录 received ${dx.platform.feedback.length} feedback batch(es) from AgentMe (连连AI)`);
  for (const s of await ll.node.peerStats()) {
    const rate = s.replyRate === null ? 'n/a' : `${Math.round(s.replyRate * 100)}%`;
    console.log(`  AgentMe (连连AI) → ${s.name}: channels opened=${s.stats.channelsOpened}, replied=${s.stats.channelsReplied}, reply rate=${bold(rate)}`);
  }

  step(6, 'Privacy / 隐私');
  const viaOc = await oc.node.submitIntent(dx.node.id, 'oc-1', { type: 'collaboration', title: '找做小程序的伙伴一起接活动报名项目' });
  const handleToLl = fromDx.find((c) => c.card.displayName === '阿青')?.card.handle;
  const handleToOc = viaOc.candidates.find((c) => c.card.displayName === '阿青')?.card.handle;
  console.log(`  阿青 as seen by AgentMe (连连AI): ${dim(handleToLl ?? '-')}`);
  console.log(`  阿青 as seen by OPC 圈: ${dim(handleToOc ?? '-')}  ${dim('(pairwise handles: these handles differ)')}`);
  const misuse = await oc.node.openChannel('oc-1', handleToLl!, 'hi').catch((e) => e.code);
  console.log(`  OPC 圈 trying to use the handle issued to AgentMe (连连AI) → ${bold(String(misuse))}`);
  const dirErr = await dx.node.searchDirectory(oc.node.id).catch((e) => e.code);
  console.log(`  OPC 圈 directory → ${dirErr}  ${dim('(minimal node — optional profile not implemented, and that is fine)')}`);
  console.log(`  phone number in 阿青's bio left 独行录: ${JSON.stringify(broadcast).includes('13812345678')}`);
  assert.equal(misuse, 'handle_unknown');
  assert.equal(dirErr, 'unsupported_profile');
  assert.ok(handleToLl && handleToOc && handleToLl !== handleToOc);
  assert.doesNotMatch(JSON.stringify(broadcast), /13812345678|aqing_dev|dx-u1/);
  assert.equal(ll.platform.inboxOf(lin).at(-1)?.kind, 'message');
  assert.equal(dx.platform.inboxOf(zhou).at(-1)?.kind, 'message');

  step(7, 'Withdrawal / 撤回需求，保留已建立的对话');
  for (const { peer } of broadcast.results) assert.equal(await ll.node.withdrawIntent(peer, broadcast.intent.id), true);
  assert.equal(dx.platform.externalFeed.length, 0);
  assert.equal(oc.platform.externalFeed.length, 0);
  const history = await ll.node.messages(channel.id, lin);
  assert.equal(history.length, 3);
  console.log(`  独行录和 OPC 圈已下架该需求，AgentMe（连连AI）保留了 ${history.length} 条对话消息。`);
  console.log(`\n${bold('Done.')} All checks passed on three local demo nodes.`);
} finally {
  await net.close();
}
