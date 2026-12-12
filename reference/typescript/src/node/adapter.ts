/**
 * The integration surface for a platform (独行录, 连连AI, an OPC community, a dating app, …).
 *
 * AINP only standardises what crosses the wire. How a platform matches, ranks, renders and
 * moderates stays inside the platform — it is expressed here as callbacks.
 */
import type { Card, Channel, DirectoryQuery, FeedbackEvent, Intent, Message, NodeId } from '../protocol/types.ts';

export interface MatchResult {
  memberId: string;
  /** Relevance in [0, 1]. */
  score: number;
  reasons?: string[];
}

/** A card as the platform knows it. The node adds the pairwise handle and scrubs PII. */
export type LocalCard = Omit<Card, 'handle'>;

export type ChannelDecision = 'open' | 'pending' | 'declined';

export interface PlatformAdapter {
  /** Host side (intent profile): match an inbound intent against local, opted-in members. */
  matchIntent(intent: Intent, ctx: { peer: NodeId; limit: number }): Promise<MatchResult[]>;

  /** Public, PII-free card of a local member. Return null if the member must not be exposed. */
  getPublicCard(memberId: string): Promise<LocalCard | null>;

  /** Host side (directory profile). Return only members who opted in to cross-network discovery. */
  searchDirectory?(query: DirectoryQuery, ctx: { peer: NodeId; limit: number }): Promise<{
    memberIds: string[];
    nextCursor?: string;
  }>;

  /**
   * Recheck current availability and blocks before delivering a new opener, even if the
   * caller has an old handle. If omitted, enforce these checks inside onChannelRequest.
   */
  canContact?(e: { memberId: string; peer: NodeId; from: Card }): Promise<boolean>;

  /**
   * Host side (channel profile): a remote member wants to talk to `memberId`.
   * Return `open` to open immediately, `pending` to wait for the member (then call
   * `node.respondToChannel` later), or `declined`.
   */
  onChannelRequest(e: { channel: Channel; memberId: string; opener: Message; intent?: Intent }): Promise<ChannelDecision>;

  /** Both sides: deliver a remote message into the local member's inbox. */
  onMessage(e: { channel: Channel; memberId: string; message: Message; remote?: Card }): Promise<void>;

  /** Both sides: the remote side changed the channel state. */
  onChannelState?(e: { channel: Channel; memberId: string; reason?: string }): Promise<void>;

  /** Upsert a broadcast by (origin, intent.id). Hide it when intent.expiresAt is reached. */
  onIntentBroadcast?(e: { origin: NodeId; intent: Intent }): Promise<void>;

  /** Stop showing a withdrawn or newly private intent. Existing channels are unaffected. */
  onIntentWithdrawn?(e: { origin: NodeId; intentId: string }): Promise<void>;

  /** Feedback profile: outcome signals from a peer about candidates we returned. */
  onFeedback?(e: { peer: NodeId; events: FeedbackEvent[] }): Promise<void>;
}
