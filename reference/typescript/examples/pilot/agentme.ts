/**
 * In-memory AgentMe (连连AI) pilot. These are projections of the Prisma rows, not
 * database clients. The extra consent, handle and channel maps belong to the bridge.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  AinpError, keywordMatch, scrubContacts, type AinpNode, type Card, type Channel, type ChannelDecision, type Intent,
  type IntentDraft, type LocalCard, type Message, type PlatformAdapter,
} from '../../src/index.ts';
import { scrubLocalCard } from '../../src/privacy/scrub.ts';
import { BroadcastFeed } from '../demo-platform.ts';

interface User {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string;
  bio: string | null;
  phone: string | null;
  email: string | null;
}

interface Profile {
  user_id: string;
  identity_text: string;
  city: string;
  tags_json: string | null;
  professions_json: string | null;
  offers_json: string | null;
  looking_json: string | null;
  contacts_json: string | null;
  ai_answer: string | null;
  ai_answer_visibility: string;
}

interface Negotiation {
  id: string;
  initiator_id: string;
  responder_id: string;
  title: string;
  status: string;
  post_id: string | null;
}

interface NegotiationMessage {
  id: string;
  negotiation_id: string;
  sender_id: string | null;
  sender_type: string;
  sender_name: string;
  client_message_id: string | null;
  content: string;
  created_at: Date;
  visible_to: string | null;
  recalled_at: Date | null;
}

type Outgoing = Pick<NegotiationMessage, 'negotiation_id' | 'sender_id' | 'content' | 'visible_to' | 'recalled_at'>;

export interface AgentMeRows {
  users: User[];
  user_card_profiles: Profile[];
  posts: {
    id: string; user_id: string; type: string; title: string; content: string;
    status: string; admin_folded: boolean;
  }[];
  matching_supply_demand_items: {
    post_id: string; user_id: string; direction: string; intent: string; text: string;
    status: string; visibility: string; source_active: boolean; conditions_json: unknown; evidence_json: unknown;
  }[];
  negotiations: Negotiation[];
  negotiation_messages: NegotiationMessage[];
  agent_memory_documents: { owner_user_id: string; body: string }[];
  agent_memories: { agent_id: string; content: string }[];
}

function array(raw: string | null): unknown[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function labels(raw: string | null) {
  return array(raw).filter((item): item is string => typeof item === 'string' && !!item.trim());
}

function publicText(raw: string | null) {
  const parts: string[] = [];
  for (const item of array(raw)) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (row.visibility === 'public' && (row.is_private === undefined || row.is_private === false)
        && (row.matching_enabled === undefined || row.matching_enabled === true)
        && typeof row.text === 'string' && row.text.trim()) parts.push(row.text.trim());
  }
  return parts.join(' · ');
}

const needTypes = new Map([
  ['employment', 'talent'], ['capital', 'financing'], ['collaboration', 'collaboration'],
  ['resource', 'resource'], ['service', 'service'],
]);

interface Binding {
  memberId: string;
  remoteId: string;
  negotiation: Negotiation;
  state: Channel['state'];
}

export class AgentMeAdapter extends BroadcastFeed implements PlatformAdapter {
  readonly rows: AgentMeRows;
  readonly home: string;
  readonly optedIn = new Set<string>();
  readonly blocks = new Map<string, Set<string>>();
  #remoteUsers = new Map<string, string>();
  #channels = new Map<string, Binding>();

  constructor(rows: AgentMeRows, home: string, optedIn: string[] = []) {
    super();
    this.rows = rows;
    this.home = home;
    for (const id of optedIn) this.optedIn.add(id);
  }

  async getPublicCard(memberId: string): Promise<LocalCard | null> {
    if (!this.optedIn.has(memberId)) return null;
    const user = this.rows.users.find((u) => u.id === memberId);
    const card = this.rows.user_card_profiles.find((p) => p.user_id === memberId);
    if (!user?.display_name.trim() || !card) return null;
    const avatar = URL.parse(user.avatar_url);
    return scrubLocalCard({
      displayName: user.display_name,
      avatarUrl: avatar?.protocol === 'https:' && !avatar.search && !avatar.hash ? avatar.href : undefined,
      headline: card.identity_text, bio: user.bio ?? undefined, roles: labels(card.professions_json),
      tags: labels(card.tags_json), canOffer: publicText(card.offers_json), seeking: publicText(card.looking_json),
      location: card.city ? { city: card.city } : undefined,
    });
  }

  async canContact({ memberId, peer, from }: { memberId: string; peer: string; from: Card }) {
    // AinpNode authenticates the caller and negotiates profiles. This layer checks member choices.
    return peer !== this.home && this.optedIn.has(memberId) && !this.blocks.get(memberId)?.has(from.handle);
  }

  async matchIntent(intent: Intent, ctx: { peer: string; limit: number }) {
    const candidates: { id: string; card: LocalCard }[] = [];
    for (const id of this.optedIn) {
      if (!await this.canContact({ memberId: id, peer: ctx.peer, from: intent.requester })) continue;
      const card = await this.getPublicCard(id);
      if (card) candidates.push({ id, card });
    }
    return keywordMatch(intent, candidates, ctx.limit);
  }

  /** Local preview only. Pass the member-approved destination(s) to submitIntent or broadcastIntent. */
  draft(memberId: string, postId: string, visibility: Intent['visibility'] = 'match_only'): IntentDraft {
    if (!this.optedIn.has(memberId)) throw new AinpError('peer_not_allowed', 'missing grant');
    if (visibility !== 'match_only' && visibility !== 'broadcast') throw new AinpError('bad_request', 'invalid visibility');
    const post = this.rows.posts.find((p) => p.id === postId && p.user_id === memberId);
    const need = this.rows.matching_supply_demand_items.find((n) => n.post_id === postId && n.user_id === memberId);
    if (!post || post.type !== 'demand' || post.status !== 'published' || post.admin_folded !== false
        || !need || need.direction !== 'need' || need.visibility !== 'public' || need.source_active !== true
        || need.status !== 'active' || !need.text.trim()) {
      throw new AinpError('content_rejected', 'need unavailable for sharing');
    }
    const title = scrubContacts(post.title.trim() || need.text.trim());
    const detail = scrubContacts(need.text.trim());
    if (Array.from(title).length > 200 || Array.from(detail).length > 4000) {
      throw new AinpError('content_rejected', 'shorten the draft before approval');
    }
    return { type: needTypes.get(need.intent) ?? 'other', title, detail, visibility };
  }

  // The foreign keys in negotiations and negotiation_messages refer to users.id.
  // A synthetic local participant represents a remote handle, with no discovery grant.
  #remoteUser(peer: string, handle: string): string {
    const key = JSON.stringify([peer, handle]);
    const previous = this.#remoteUsers.get(key);
    if (previous) return previous;
    const id = randomUUID();
    this.rows.users.push({ id, username: 'ainp_' + id, display_name: '跨平台成员', avatar_url: '', bio: null, phone: null, email: null });
    this.#remoteUsers.set(key, id);
    return id;
  }

  binding(ch: Channel): Binding | undefined {
    return this.#channels.get(JSON.stringify([ch.host, ch.id]));
  }

  #bind(ch: Channel, memberId: string): Binding {
    const incoming = ch.host === this.home;
    if (incoming === (ch.origin === this.home)) throw new AinpError('peer_not_allowed', 'expected one local participant');
    const existing = this.binding(ch);
    if (existing) {
      if (existing.memberId !== memberId) throw new AinpError('conflict', 'local participant mismatch');
      // An acknowledgement may have been delayed behind a remote close.
      if (existing.state === 'pending' || (existing.state === 'open' && ch.state === 'closed')) existing.state = ch.state;
      return existing;
    }
    const remoteId = incoming ? this.#remoteUser(ch.origin, ch.from.handle) : this.#remoteUser(ch.host, ch.to);
    const negotiation = {
      id: randomUUID(), title: '跨平台会话', status: 'negotiating', post_id: null,
      initiator_id: incoming ? remoteId : memberId, responder_id: incoming ? memberId : remoteId,
    };
    this.rows.negotiations.push(negotiation);
    const binding = { negotiation, memberId, remoteId, state: ch.state };
    this.#channels.set(JSON.stringify([ch.host, ch.id]), binding);
    return binding;
  }

  #append(binding: Binding, message: Message, direction: 'in' | 'out') {
    const sender = direction === 'in' ? binding.remoteId : binding.memberId;
    const id = createHash('sha256').update(message.id).digest('hex');
    const messages = this.rows.negotiation_messages;
    const previous = messages.find((row) => row.negotiation_id === binding.negotiation.id &&
      row.sender_id === sender && row.client_message_id === id);
    if (previous) {
      if (previous.content !== message.text) throw new AinpError('conflict', 'message id reused');
      return;
    }
    const user = this.rows.users.find((u) => u.id === sender);
    if (!user) throw new AinpError('member_unavailable', 'missing local sender');
    messages.push({
      id: randomUUID(), negotiation_id: binding.negotiation.id, sender_id: sender, sender_name: user.display_name,
      sender_type: 'human', client_message_id: id, content: message.text, created_at: new Date(message.sentAt),
      visible_to: null, recalled_at: null,
    });
  }

  async onChannelRequest({ channel, memberId, opener }: { channel: Channel; memberId: string; opener: Message }): Promise<ChannelDecision> {
    this.#append(this.#bind(channel, memberId), opener, 'in');
    return 'pending';
  }

  async onMessage({ channel, memberId, message }: { channel: Channel; memberId: string; message: Message }) {
    this.#append(this.#bind(channel, memberId), message, 'in');
  }

  async onChannelState({ channel, memberId }: { channel: Channel; memberId: string; initial?: boolean }) {
    this.#bind(channel, memberId);
  }

  /** Confirm a single composed message before persisting it. A retry reuses its wire ID. */
  async sendApproved(
    node: AinpNode, ch: Channel, draft: Outgoing, approval: { memberId: string; text: string; messageId: string },
  ) {
    const binding = this.binding(ch);
    if (!binding || binding.memberId !== approval.memberId || draft.sender_id !== approval.memberId ||
        draft.negotiation_id !== binding.negotiation.id || draft.visible_to !== null || draft.recalled_at !== null ||
        draft.content !== approval.text || scrubContacts(draft.content) !== draft.content) {
      throw new AinpError('content_rejected', 'expected an approved public reply for this channel');
    }
    const message = await node.sendMessage(ch.id, approval.memberId, draft.content, { messageId: approval.messageId });
    await this.syncLocal(node, ch.id, approval.memberId);
    return message;
  }

  /** Mirror acknowledged local actions. Never forward a local inbox or the owner's private notes. */
  async syncLocal(node: AinpNode, id: string, memberId: string) {
    const ch = await node.store.getChannel(id);
    if (!ch || ch.localMemberId !== memberId) throw new AinpError('not_found', 'unknown channel');
    const binding = this.#bind(ch, memberId);
    for (const message of await node.messages(id, memberId)) {
      if (message.direction === 'out') this.#append(binding, message, 'out');
    }
  }
}
