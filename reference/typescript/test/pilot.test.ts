import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentMeAdapter } from '../examples/pilot/agentme.ts';
import { Report } from '../examples/pilot/common.ts';
import { agentMeRows, assertPublicPayload, chen, lin, optedOut, post } from '../examples/pilot/fixtures.ts';
import { runLocal } from '../examples/pilot/local.ts';
import type { Channel, Message } from '../src/index.ts';

const peer = 'https://partner.example';
function fixture() {
  const db = agentMeRows();
  const adapter = new AgentMeAdapter(db, peer, [lin, chen]);
  return { db, adapter, user: db.users[0]!, profile: db.user_card_profiles[0]!, need: db.matching_supply_demand_items[0]! };
}

test('pilot projects only approved AgentMe fields, including nested item visibility and opt-out', async () => {
  const { adapter, profile, user } = fixture();
  assert.equal(await adapter.getPublicCard(optedOut), null);
  const card = await adapter.getPublicCard(lin);
  assert.deepEqual(card, {
    displayName: '林一', avatarUrl: 'https://static.example/pilot.png', headline: '活动主理人',
    bio: '展示简介，测试联系方式 [phone hidden]', roles: ['community'], tags: ['活动策划'],
    canOffer: '活动策划', seeking: '微信小程序开发', location: { city: '上海' },
  });
  assertPublicPayload(JSON.stringify(card));
  for (const raw of ['{', 'null', '42', '{}', '["PRIVATE-OLD"]', JSON.stringify([
    { text: 'PRIVATE-MISSING-VISIBILITY' }, { visibility: 'public', text: 'PRIVATE-FLAG', is_private: true },
    { visibility: 'public', text: 'PRIVATE-DISABLED', matching_enabled: 'false' },
    { visibility: 'private', text: 'PRIVATE-HIDDEN' }, { visibility: 'public', text: {} },
  ])]) {
    profile.offers_json = raw;
    profile.looking_json = raw;
    profile.tags_json = '["活动", {"text": "PRIVATE-FIELD"}]';
    profile.professions_json = '{';
    user.avatar_url = 'https://static.example/avatar?token=PRIVATE-URL';
    const filtered = await adapter.getPublicCard(lin);
    assert.deepEqual(filtered?.tags, ['活动']);
    assert.equal(filtered?.roles, undefined);
    assert.equal(filtered?.canOffer, undefined);
    assert.equal(filtered?.seeking, undefined);
    assert.equal(filtered?.avatarUrl, undefined);
    assertPublicPayload(JSON.stringify(filtered));
  }
  adapter.optedIn.delete(lin);
  assert.equal(await adapter.getPublicCard(lin), null);
});

test('only an active public need on the member’s own published post yields an AgentMe draft', () => {
  const { db, adapter, need } = fixture();
  const draft = () => adapter.draft(lin, post, peer);
  assert.deepEqual(draft(), { title: db.posts[0]!.title, detail: need.text, type: 'talent', visibility: 'match_only' });
  assertPublicPayload(JSON.stringify(draft()));
  assert.equal(adapter.draft(lin, post, peer, 'broadcast').visibility, 'broadcast');
  assert.throws(() => adapter.draft(lin, post, 'https://other.example'), { code: 'peer_not_allowed' });
  assert.throws(() => adapter.draft(chen, post, peer), { code: 'content_rejected' });
  for (const change of [{ status: 'draft' }, { admin_folded: true }, { user_id: chen }, { type: 'community' }]) {
    const { db, adapter } = fixture();
    Object.assign(db.posts[0]!, change);
    assert.throws(() => adapter.draft(lin, post, peer), { code: 'content_rejected' });
  }
  for (const change of [
    { source_active: false }, { status: 'paused' }, { visibility: 'private' }, { direction: 'offer' },
    { user_id: chen }, { post_id: 'wrong' }, { text: '  ' }, { text: '长'.repeat(4001) },
  ]) {
    const { adapter, need } = fixture();
    Object.assign(need, change);
    assert.throws(() => adapter.draft(lin, post, peer), { code: 'content_rejected' });
  }
  adapter.optedIn.clear();
  assert.throws(draft, { code: 'peer_not_allowed' });
});

test('AgentMe callback re-delivery is idempotent at the local composite key and preserves recalls', async () => {
  const { db, adapter } = fixture();
  const now = new Date().toISOString();
  const channel: Channel = {
    id: 'ch_one', host: 'https://local.example', origin: peer, state: 'pending', createdAt: now, updatedAt: now,
    from: { handle: 'h_sender@partner.example', displayName: '测试' }, to: 'h_local@local.example',
  };
  const opener: Message = {
    channelId: channel.id, from: channel.from.handle, id: '字'.repeat(128), text: '你好', sentAt: now,
  };
  const deliver = () => adapter.onChannelRequest({ channel, memberId: chen, opener });
  assert.deepEqual(await Promise.all([deliver(), deliver()]), ['pending', 'pending']);
  const row = db.negotiation_messages[0]!;
  const binding = adapter.binding(channel)!;
  assert.equal(row.negotiation_id, binding.negotiation.id);
  assert.equal(row.sender_id, binding.remoteId);
  assert.equal(row.sender_id, binding.negotiation.initiator_id);
  assert.equal(binding.negotiation.responder_id, chen);
  assert.ok(db.users.some((u) => u.id === row.sender_id));
  assert.equal(await adapter.getPublicCard(binding.remoteId), null);
  assert.match(row.client_message_id!, /^[0-9a-f]{64}$/);
  row.recalled_at = new Date();
  await deliver();
  assert.equal(db.negotiation_messages.length, 1);
  assert.ok(db.negotiation_messages[0]!.recalled_at);
  await assert.rejects(adapter.onMessage({ channel, memberId: chen, message: { ...opener, text: '变更' } }),
    { code: 'conflict' });
  const second = { ...channel, id: 'ch_two' };
  await adapter.onChannelRequest({ channel: second, memberId: chen, opener: { ...opener, channelId: second.id } });
  assert.equal(db.negotiations.length, 2);
  assert.equal(db.negotiation_messages.length, 2);
  assert.equal(db.negotiation_messages[1]!.sender_id, row.sender_id);
  assert.notEqual(db.negotiation_messages[1]!.negotiation_id, row.negotiation_id);
});

test('wire guard rejects private field names and test markers even inside allowed text fields', () => {
  for (const obj of [
    { contacts_json: 'x' }, { ai_answer: 'x' }, { phone: 'x' }, { agent_memories: [] },
    { card: { bio: 'PRIVATE-NOTE' } }, { reasons: ['aqing_dev'] }, { detail: '13712345678' },
  ]) assert.throws(() => assertPublicPayload(JSON.stringify(obj)));
});

test('Stage 1 local pilot verifies both directions, lost receipts, storage and public wire projections', { timeout: 10000 }, async () => {
  const report = new Report('local');
  await runLocal(report);
  const { checks, metrics, ok } = report.result();
  assert.ok(ok && checks.every((c) => c.status === 'pass'));
  for (const direction of ['agentme_to_duxinglu', 'duxinglu_to_agentme']) {
    assert.equal(metrics[direction + '.channelsOpened'], 3);
    assert.equal(metrics[direction + '.channelsReplied'], 1);
    assert.equal(metrics[direction + '.replyRate'], 1 / 3);
    assert.ok(checks.some((c) => c.name === direction + '.close_before_acceptance_ack'));
  }
  assert.equal(metrics.agentMeConfirmedDeals, 0);
  assert.equal(metrics.lostReceipts, 4);
  assert.equal(metrics.privateMarkerHits, 0);
  assertPublicPayload(JSON.stringify(report.result()));
});

test('pilot CLI reports incomplete remote settings as JSON with a failing exit code', () => {
  const cli = fileURLToPath(new URL('../examples/pilot-interop.ts', import.meta.url));
  const result = spawnSync(process.execPath, [cli], {
    env: { AINP_PEER_URL: 'https://test.example' }, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.mode, 'remote');
  assert.equal(report.ok, false);
  assert.equal(report.checks[0].name, 'configuration');
});

test('pilot --local ignores even a configured remote URL and emits only the local JSON report', () => {
  const cli = fileURLToPath(new URL('../examples/pilot-interop.ts', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--local'], {
    env: { AINP_PEER_URL: 'https://test.example' }, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).mode, 'local');
  assert.equal(JSON.parse(result.stdout).ok, true);
  assertPublicPayload(result.stdout);
});
