/** Deterministic synthetic accounts. No script names or business fields are added to AINP. */
import type { Channel, ChannelDecision, Intent, Message, NodePolicy } from '../../src/index.ts';
import { AgentMeAdapter, type AgentMeRows } from '../pilot/agentme.ts';

const scripts = {
  accept: 'Accept, then acknowledge the first message once',
  pending: 'Keep the invitation pending for a cancellation test',
  decline: 'Decline the invitation',
  close: 'Accept, then close on the first message',
};

function syntheticRows(ids: string[]): AgentMeRows {
  return {
    users: ids.map((id) => ({
      id, username: id, display_name: 'Sandbox ' + id, avatar_url: '', bio: 'Synthetic test member',
      phone: null, email: null,
    })),
    user_card_profiles: ids.map((user_id) => ({
      user_id, identity_text: scripts[user_id as keyof typeof scripts], city: '',
      tags_json: JSON.stringify(['sandbox-' + user_id]), professions_json: null,
      offers_json: null, looking_json: null, contacts_json: null, ai_answer: null, ai_answer_visibility: 'private',
    })),
    posts: [], matching_supply_demand_items: [], negotiations: [], negotiation_messages: [],
    agent_memory_documents: [], agent_memories: [],
  };
}

export type Action = 'open' | 'declined' | 'ack' | 'closed';
type Schedule = (channel: Channel, member: string, action: Action) => void;

export class SandboxAdapter extends AgentMeAdapter {
  #schedule: Schedule;
  #acceptance: NodePolicy['channelAcceptance'];
  #answered = new Set<string>();

  constructor(home: string, acceptance: NodePolicy['channelAcceptance'], schedule: Schedule) {
    const ids = Object.keys(scripts).filter((id) => id !== 'pending' || acceptance === 'member_consent');
    super(syntheticRows(ids), home, ids);
    this.#acceptance = acceptance;
    this.#schedule = schedule;
  }

  override async matchIntent(intent: Intent, ctx: { peer: string; limit: number }) {
    // Ordinary requests get all scenarios (subject to maxCandidates). A standard tag can
    // select one specific recipient even for clients requesting at most one result.
    const tags = new Set(intent.tags);
    if (tags.has('sandbox-empty')) return [];
    const filtered = Object.keys(scripts).some((id) => tags.has('sandbox-' + id));
    const matches = [];
    for (const memberId of this.optedIn) {
      if (filtered && !tags.has('sandbox-' + memberId)) continue;
      if (!await this.canContact({ memberId, peer: ctx.peer, from: intent.requester })) continue;
      matches.push({ memberId, score: 1 - matches.length / 10, reasons: ['Synthetic interoperability test'] });
      if (matches.length === ctx.limit) break;
    }
    return matches;
  }

  override async onChannelRequest(e: { channel: Channel; memberId: string; opener: Message }): Promise<ChannelDecision> {
    await super.onChannelRequest(e);
    if (this.#acceptance === 'member_consent') return 'pending';
    return e.memberId === 'decline' ? 'declined' : 'open';
  }

  override async onChannelState(e: { channel: Channel; memberId: string; initial?: boolean }) {
    await super.onChannelState(e);
    if (e.initial && e.channel.state === 'pending' && e.memberId !== 'pending') {
      this.#schedule(e.channel, e.memberId, e.memberId === 'decline' ? 'declined' : 'open');
    }
    if (e.channel.state === 'closed' || e.channel.state === 'declined') this.#answered.delete(e.channel.id);
  }

  override async onMessage(e: { channel: Channel; memberId: string; message: Message }) {
    await super.onMessage(e);
    if (this.#answered.has(e.channel.id)) return;
    // Never reflect input or set up an endless bot-to-bot conversation.
    this.#answered.add(e.channel.id);
    this.#schedule(e.channel, e.memberId, e.memberId === 'close' ? 'closed' : 'ack');
  }
}
