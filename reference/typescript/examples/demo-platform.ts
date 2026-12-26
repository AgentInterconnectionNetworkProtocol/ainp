/**
 * A toy platform used by the examples and tests: members, an inbox, a feed of external intents.
 * Everything a real platform keeps (phone numbers, WeChat IDs, private notes) stays in here —
 * only `card` is ever handed to the AINP node, which also scrubs it.
 */
import { keywordMatch, tokenize } from '../src/match/keyword.ts';
import type { ChannelDecision, LocalCard, MatchResult, PlatformAdapter } from '../src/node/adapter.ts';
import type { Card, Channel, DirectoryQuery, FeedbackEvent, Intent, Message, NodeId } from '../src/protocol/types.ts';

export interface DemoMember {
  id: string;
  card: LocalCard;
  /** Private data that MUST never leave the platform. */
  private?: { phone?: string; wechat?: string };
  /** Opted in to being matched for intents from other platforms. Default false. */
  discoverable?: boolean;
  /** Opted in to the public cross-network directory. Default false. */
  inDirectory?: boolean;
  /** Pairwise handles this member has blocked. Never part of a public card. */
  blockedHandles?: string[];
}

export interface InboxItem {
  memberId: string;
  kind: 'channel_request' | 'message' | 'channel_state';
  channelId: string;
  from?: string;
  text?: string;
  state?: string;
}

/** Shared presentation of partner posts, keyed independently of local post IDs. */
export class BroadcastFeed {
  #broadcasts = new Map<string, { origin: NodeId; intent: Intent }>();

  get externalFeed() {
    return this.activeBroadcasts(Date.now());
  }

  /** Inspect visibility at a time boundary without advancing the live feed's clock. */
  activeBroadcasts(now: number) {
    const visible = [];
    for (const [key, item] of this.#broadcasts) {
      const expiry = Date.parse(item.intent.expiresAt);
      if (expiry > now) visible.push(item);
      else if (expiry <= Date.now()) this.#broadcasts.delete(key);
    }
    return visible;
  }

  async onIntentBroadcast({ origin, intent }: { origin: NodeId; intent: Intent }) {
    this.#broadcasts.set(`${origin}|${intent.id}`, { origin, intent: structuredClone(intent) });
  }

  async onIntentWithdrawn({ origin, intentId }: { origin: NodeId; intentId: string }) {
    this.#broadcasts.delete(`${origin}|${intentId}`);
  }
}

export class DemoPlatform extends BroadcastFeed implements PlatformAdapter {
  readonly name: string;
  readonly members = new Map<string, DemoMember>();
  readonly inbox: InboxItem[] = [];
  readonly feedback: { peer: NodeId; events: FeedbackEvent[] }[] = [];
  acceptance: 'auto' | 'member_consent';

  constructor(name: string, members: DemoMember[], acceptance: 'auto' | 'member_consent' = 'member_consent') {
    super();
    this.name = name;
    this.acceptance = acceptance;
    for (const m of members) this.members.set(m.id, structuredClone(m));
  }

  inboxOf(memberId: string): InboxItem[] {
    return this.inbox.filter((i) => i.memberId === memberId);
  }

  async matchIntent(intent: Intent, ctx: { peer: NodeId; limit: number }): Promise<MatchResult[]> {
    const optedIn = [...this.members.values()].filter((m) => m.discoverable === true);
    return keywordMatch(intent, optedIn, ctx.limit);
  }

  async getPublicCard(memberId: string): Promise<LocalCard | null> {
    const m = this.members.get(memberId);
    return m && (m.discoverable || m.inDirectory) ? m.card : null;
  }

  async canContact({ memberId, from }: { memberId: string; from: Card }) {
    const m = this.members.get(memberId);
    return !!m && (m.discoverable === true || m.inDirectory === true) && !m.blockedHandles?.includes(from.handle);
  }

  async searchDirectory(query: DirectoryQuery, ctx: { peer: NodeId; limit: number }) {
    const q = tokenize(query.q ?? '');
    const offset = Number(query.cursor ?? 0) || 0;
    const hits = [...this.members.values()].filter((m) => {
      if (!m.inDirectory) return false;
      if (query.roles?.length && !query.roles.some((r) => m.card.roles?.includes(r))) return false;
      if (query.tags?.length && !query.tags.some((t) => m.card.tags?.includes(t))) return false;
      if (q.size === 0) return true;
      const text = tokenize([m.card.headline, m.card.bio, m.card.canOffer, ...(m.card.tags ?? [])].join(' '));
      return [...q].some((t) => text.has(t));
    });
    const page = hits.slice(offset, offset + ctx.limit).map((m) => m.id);
    const next = offset + ctx.limit < hits.length ? String(offset + ctx.limit) : undefined;
    return { memberIds: page, ...(next ? { nextCursor: next } : {}) };
  }

  async onChannelRequest(e: { channel: Channel; memberId: string; opener: Message }): Promise<ChannelDecision> {
    this.inbox.push({ memberId: e.memberId, kind: 'channel_request', channelId: e.channel.id, from: e.channel.from.displayName, text: e.opener.text });
    return this.acceptance === 'auto' ? 'open' : 'pending';
  }

  async onMessage(e: { channel: Channel; memberId: string; message: Message; remote?: { displayName: string } }) {
    this.inbox.push({ memberId: e.memberId, kind: 'message', channelId: e.channel.id, from: e.remote?.displayName ?? e.message.from, text: e.message.text });
  }

  async onChannelState(e: { channel: Channel; memberId: string; initial?: boolean }) {
    if (e.initial) {
      const request = this.inbox.find((item) => item.kind === 'channel_request' && item.channelId === e.channel.id);
      if (request) request.state = e.channel.state;
      return;
    }
    this.inbox.push({ memberId: e.memberId, kind: 'channel_state', channelId: e.channel.id, state: e.channel.state });
  }

  async onFeedback(e: { peer: NodeId; events: FeedbackEvent[] }) {
    this.feedback.push(e);
  }
}
