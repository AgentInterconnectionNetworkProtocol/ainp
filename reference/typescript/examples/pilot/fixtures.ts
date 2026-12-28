/** Fictional rows for the pilot. No database, model, account or production service is used. */
import { DemoPlatform } from '../demo-platform.ts';
import { duxingluMembers } from '../members.ts';
import type { IntentDraft, RegisteredIntentType } from '../../src/index.ts';
import type { AgentMeRows } from './agentme.ts';

export const lin = 'am-pilot-lin';
export const chen = 'am-pilot-chen';
export const post = 'am-pilot-post';
export const optedOut = 'am-pilot-inactive';

// Founding-platform mapping from docs/pilot.zh-CN.md. No dependency on a live REST service.
const needTypes = {
  EXPERIENCE: 'service', QA: 'question', RESOURCE: 'resource', COLLAB: 'collaboration',
  FINANCING: 'financing', CHAT: 'chat', GIG: 'talent', OTHER: 'other',
} satisfies Record<string, RegisteredIntentType>;

export function duxingluDraft(need: { type: keyof typeof needTypes; title: string }): IntentDraft {
  return { type: needTypes[need.type], title: need.title, visibility: 'match_only' };
}

export function agentMeRows(): AgentMeRows {
  const members = [
    [lin, '林一', '活动主理人', 'community', '活动策划', '微信小程序开发'],
    [chen, '陈总', '天使投资人', 'investor', 'AI 种子轮融资', '技术团队'],
    [optedOut, 'PRIVATE-OPT-OUT', '投资人', 'investor', 'AI 种子轮融资', '技术团队'],
  ] as const;
  return {
    users: members.map(([id, display_name]) => ({
      id, username: 'PRIVATE-' + id, display_name, avatar_url: 'https://static.example/pilot.png',
      bio: '展示简介，测试联系方式 13912345678', phone: '13712345678', email: 'pilot-private@example.invalid',
    })),
    user_card_profiles: members.map(([user_id, , identity_text, role, offer, seeking]) => ({
      user_id, identity_text, city: '上海', tags_json: JSON.stringify([offer]), professions_json: JSON.stringify([role]),
      offers_json: JSON.stringify([
        { text: offer, visibility: 'public', matching_enabled: true, note: 'PRIVATE-NOTE' },
        { text: 'PRIVATE-OFFER', visibility: 'private' },
        { text: 'PRIVATE-PAUSED', visibility: 'public', matching_enabled: false },
      ]),
      looking_json: JSON.stringify([
        { text: seeking, visibility: 'public' }, { text: 'PRIVATE-NEED', visibility: 'public', is_private: true },
      ]),
      contacts_json: '[{"wechat":"PRIVATE-WECHAT"}]', ai_answer: 'PRIVATE-ANSWER', ai_answer_visibility: 'private',
    })),
    posts: [{
      id: post, user_id: lin, type: 'demand', title: '联调测试 · 微信小程序开发', content: 'PRIVATE-RAW-POST',
      status: 'published', admin_folded: false,
    }],
    matching_supply_demand_items: [{
      post_id: post, user_id: lin, direction: 'need', intent: 'employment', status: 'active', source_active: true,
      visibility: 'public', text: '测试数据，仅验证活动报名和签到功能的匹配，请勿联系。',
      conditions_json: [{ key: 'budget', value: 'PRIVATE-BUDGET' }], evidence_json: ['PRIVATE-EVIDENCE'],
    }],
    negotiations: [], negotiation_messages: [],
    agent_memory_documents: [{ owner_user_id: lin, body: 'PRIVATE-DOCUMENT' }],
    agent_memories: [{ agent_id: 'pilot-agent', content: 'PRIVATE-MEMORY' }],
  };
}

export function duxingluPilot() {
  // The same public card structure as get_my_card. A stronger but opted-out match is a control.
  // Basic has no directory consent. Opting out of matching must invalidate existing handles.
  const selected = duxingluMembers.filter((m) => m.id === 'dx-u1' || m.id === 'dx-u3')
    .map((m) => ({ ...m, inDirectory: false }));
  return new DemoPlatform('独行录', [...selected, {
    id: 'dx-inactive', discoverable: false,
    card: { displayName: 'PRIVATE-DX', roles: ['developer'], canOffer: '微信小程序开发，活动报名和签到功能' },
  }], 'member_consent');
}

// Test both field names and forbidden values under otherwise legitimate keys such as "bio" or "reasons".
const privateFields = /"(?:contacts_json|phone|email|ai_answer|agent_memor(?:y_documents|ies)|conditions_json|evidence_json|user_id|sender_id|client_message_id|visible_to|recalled_at)"\s*:/;
const privateValues = /PRIVATE-|am-pilot-|dx-u[13]|dx-inactive|pilot-private@|13[789]12345678|aqing_dev/i;

export function assertPublicPayload(body: string) {
  if (privateFields.test(body) || privateValues.test(body)) throw new Error('private field or test marker crossed the wire');
}
