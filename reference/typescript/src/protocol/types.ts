/**
 * AINP v0.1 wire types (spec §5–§10). These mirror the JSON Schemas in /schemas.
 * All timestamps are RFC 3339 strings in UTC. All fields not marked optional are required.
 */
import type { ErrorCode, ProfileName } from './constants.ts';

// ---------------------------------------------------------------------------
// Core (spec §5)
// ---------------------------------------------------------------------------

/** A node is identified by its HTTPS origin, e.g. `https://opcmenu.com` (spec §5.1). */
export type NodeId = string;

export interface PublicKeyInfo {
  /** Key id, unique within the node. */
  id: string;
  alg: 'Ed25519';
  /** Raw 32-byte public key, base64url without padding. */
  publicKey: string;
  /** Optional expiry; verifiers MUST reject signatures from expired keys. */
  notAfter?: string;
}

export interface NodePolicy {
  /** `open`: any signed node may call; `allowlist`: only peers accepted by `hello`. */
  peering: 'open' | 'allowlist';
  /** Default/max candidates returned per intent. */
  maxCandidatesPerIntent: number;
  /** Whether new channels open immediately (`auto`) or wait for the member (`member_consent`). */
  channelAcceptance: 'auto' | 'member_consent';
  /** Free-form human-readable policies (terms, content rules). */
  termsUrl?: string;
}

export interface Manifest {
  ainp: string;
  node: NodeId;
  name: string;
  description?: string;
  homepage?: string;
  logo?: string;
  /** Base URL of the AINP HTTP API, e.g. `https://api.opcmenu.com/ainp/v1`. */
  endpoint: string;
  /** Supported profiles and their versions. `core` MUST be present. */
  profiles: Partial<Record<ProfileName, string>>;
  keys: PublicKeyInfo[];
  intentTypes?: string[];
  locales?: string[];
  policy: NodePolicy;
  contact?: { email?: string; url?: string };
  updatedAt: string;
}

export interface ErrorExit {
  /** Human/agent readable next step, e.g. "Try again tomorrow" or "Open the member's profile". */
  title: string;
  /** Machine hint, e.g. `retry_after`, `open_url`, `use_directory`. */
  action?: string;
  url?: string;
}

export interface ErrorBody {
  error: {
    code: ErrorCode | `x-${string}`;
    message: string;
    retryable: boolean;
    retryAfter?: number;
    exits?: ErrorExit[];
  };
}

export interface HelloRequest {
  manifestUrl?: string;
  message?: string;
}

export interface HelloResponse {
  status: 'accepted' | 'pending' | 'rejected';
  node: NodeId;
  /** Profiles both sides support, with the lower common version. */
  profiles: Partial<Record<ProfileName, string>>;
}

// ---------------------------------------------------------------------------
// Data model (spec §6)
// ---------------------------------------------------------------------------

/**
 * `<opaque>@<node-authority>`, e.g. `h_Qm9b3lV8pXk2@opcmenu.com`.
 * Pairwise-pseudonymous: the same member has a different handle towards each peer (spec §6.1).
 */
export type Handle = string;

export interface Location {
  city?: string;
  region?: string;
  /** ISO 3166-1 alpha-2. */
  country?: string;
  remote?: boolean;
}

/** Public, PII-free projection of a member: the "name card" / 名片 (spec §6.2). */
export interface Card {
  handle: Handle;
  displayName: string;
  avatarUrl?: string;
  headline?: string;
  bio?: string;
  /** Roles such as `founder`, `opc`, `investor`, `developer`, `designer`, `community`. */
  roles?: string[];
  tags?: string[];
  /** What this member can provide. The matching axis of the network. */
  canOffer?: string;
  /** What this member is looking for. */
  seeking?: string;
  location?: Location;
  languages?: string[];
  /** Public profile page on the host platform (optional, for humans). */
  profileUrl?: string;
  verified?: { phone?: boolean; identity?: boolean; organization?: string };
  updatedAt?: string;
}

/** A need / demand broadcast into the network: the unit of exchange (spec §6.3). */
export interface Intent {
  /** Unique within the origin node. Hosts key intents by (origin node, id). */
  id: string;
  type: string;
  title: string;
  detail?: string;
  tags?: string[];
  locale?: string;
  location?: Location;
  /** Card of the requesting member, with a handle on the origin node. */
  requester: Card;
  /**
   * `match_only`: host matches and returns candidates; nothing is shown to its members.
   * `broadcast`: host MAY additionally show the intent to its members, who may open channels back.
   */
  visibility: 'match_only' | 'broadcast';
  createdAt: string;
  expiresAt: string;
  extensions?: Record<string, unknown>;
}

export interface Candidate {
  card: Card;
  /** Host-side relevance in [0, 1]. Not comparable across hosts. */
  score: number;
  /** Short human-readable reasons, e.g. "canOffer: 小程序开发". */
  reasons?: string[];
}

export type ChannelState = 'pending' | 'open' | 'declined' | 'closed';

export interface Channel {
  /** Minted by the host node, unique within it. Peers key channels by (host node, id). */
  id: string;
  host: NodeId;
  origin: NodeId;
  /** Origin-side member (initiator). */
  from: Card;
  /** Host-side member handle (recipient). */
  to: Handle;
  intentId?: string;
  state: ChannelState;
  createdAt: string;
  updatedAt: string;
}

export interface Message {
  /** Sender-generated, globally unique (UUID recommended). Used for idempotency. */
  id: string;
  channelId: string;
  from: Handle;
  text: string;
  sentAt: string;
}

// ---------------------------------------------------------------------------
// Profile payloads (spec §7–§10)
// ---------------------------------------------------------------------------

export interface SubmitIntentRequest {
  intent: Intent;
  maxCandidates?: number;
}

export interface SubmitIntentResponse {
  intentId: string;
  candidates: Candidate[];
  expiresAt: string;
}

export interface OpenChannelRequest {
  /** Idempotency key chosen by origin. Repeating it returns the same channel. */
  requestId: string;
  from: Card;
  to: Handle;
  intentId?: string;
  opener: { text: string };
}

export interface OpenChannelResponse {
  channel: Channel;
}

export interface SendMessageRequest {
  message: Message;
}

export interface UpdateChannelRequest {
  state: 'open' | 'declined' | 'closed';
  reason?: string;
}

export interface DirectoryQuery {
  q?: string;
  tags?: string[];
  roles?: string[];
  cursor?: string;
  limit?: number;
}

export interface DirectoryResponse {
  cards: Card[];
  nextCursor?: string;
}

export type FeedbackEventType =
  | 'candidate.viewed'
  | 'channel.replied'
  | 'channel.accepted'
  | 'channel.declined'
  | 'deal.completed'
  | 'report.spam'
  | 'report.abuse';

export interface FeedbackEvent {
  /** Stable across delivery retries, unique within the sending node. */
  id?: string;
  type: FeedbackEventType;
  intentId?: string;
  channelId?: string;
  handle?: Handle;
  at: string;
  note?: string;
}

export interface FeedbackRequest {
  events: FeedbackEvent[];
}
