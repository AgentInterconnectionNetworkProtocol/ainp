/**
 * Storage abstraction for node state. The in-memory implementation is enough for the demo and
 * tests; production nodes implement `AinpStore` on top of their own database.
 */
import type { Card, Channel, FeedbackEvent, Intent, Manifest, Message, NodeId } from '../protocol/types.ts';

export interface PeerRecord {
  node: NodeId;
  manifest: Manifest;
  /** The handshake may select fewer profiles than the remote manifest advertises. */
  negotiatedProfiles?: Manifest['profiles'];
  status: 'accepted' | 'pending' | 'rejected';
  since: string;
  /** Counters used for per-peer quality signals (spec §10.3, non-normative). */
  stats: {
    intentsSent: number;
    intentsReceived: number;
    candidatesReceived: number;
    channelsOpened: number;
    channelsReplied: number;
    channelsReceived: number;
    reports: number;
  };
}

export interface ChannelRecord extends Channel {
  /** `origin`: our member initiated; `host`: the remote member contacted our member. */
  role: 'origin' | 'host';
  localMemberId: string;
  /** The peer node on the other side. */
  peer: NodeId;
  /** Card of the remote party, when known. */
  remoteCard?: Card;
  requestId?: string;
  remoteReplied?: boolean;
}

export interface StoredMessage extends Message {
  direction: 'in' | 'out';
  host: NodeId;
}

export interface AinpStore {
  rememberHandle(handle: string, memberId: string, peer: NodeId): Promise<void>;
  resolveHandle(handle: string): Promise<{ memberId: string; peer: NodeId } | null>;

  savePeer(p: PeerRecord): Promise<void>;
  getPeer(node: NodeId): Promise<PeerRecord | null>;
  listPeers(): Promise<PeerRecord[]>;

  saveChannel(c: ChannelRecord): Promise<void>;
  getChannel(id: string): Promise<ChannelRecord | null>;
  findChannelByRequest(origin: NodeId, requestId: string): Promise<ChannelRecord | null>;
  listChannels(filter?: { memberId?: string }): Promise<ChannelRecord[]>;

  getMessage(direction: StoredMessage['direction'], id: string): Promise<StoredMessage | null>;
  saveMessage(m: StoredMessage): Promise<boolean>; // false when the id already exists (idempotency)
  listMessages(channelId: string): Promise<StoredMessage[]>;

  saveInboundIntent(origin: NodeId, intent: Intent): Promise<void>;
  getInboundIntent(origin: NodeId, id: string): Promise<Intent | null>;
  deleteInboundIntent(origin: NodeId, id: string): Promise<boolean>;
  listInboundIntents(): Promise<{ origin: NodeId; intent: Intent }[]>;
  /** Keep the latest of all accepted expiries and withdrawal deadlines (Unix milliseconds). */
  markIntentWithdrawn(origin: NodeId, id: string, untilMs: number): Promise<void>;
  isIntentWithdrawn(origin: NodeId, id: string): Promise<boolean>;

  /** Atomically insert unseen events and return only the inserted subset, in input order. */
  addFeedback(peer: NodeId, events: FeedbackEvent[]): Promise<FeedbackEvent[]>;
}

export class MemoryStore implements AinpStore {
  #handles = new Map<string, { memberId: string; peer: NodeId }>();
  #peers = new Map<NodeId, PeerRecord>();
  #channels = new Map<string, ChannelRecord>();
  #messages = new Map<string, StoredMessage[]>();
  #messageIds = new Map<string, StoredMessage>();
  #intents = new Map<string, { origin: NodeId; intent: Intent; latestExpiry: number }>();
  #withdrawals = new Map<string, number>();
  #nextSweep = 0;
  #feedbackIds = new Set<string>();
  readonly feedback: { peer: NodeId; event: FeedbackEvent }[] = [];

  async rememberHandle(handle: string, memberId: string, peer: NodeId) {
    this.#handles.set(handle, { memberId, peer });
  }
  async resolveHandle(handle: string) {
    return this.#handles.get(handle) ?? null;
  }

  async savePeer(p: PeerRecord) {
    this.#peers.set(p.node, structuredClone(p));
  }
  async getPeer(node: NodeId) {
    const p = this.#peers.get(node);
    return p ? structuredClone(p) : null;
  }
  async listPeers() {
    return [...this.#peers.values()].map((p) => structuredClone(p));
  }

  async saveChannel(c: ChannelRecord) {
    this.#channels.set(c.id, structuredClone(c));
  }
  async getChannel(id: string) {
    const c = this.#channels.get(id);
    return c ? structuredClone(c) : null;
  }
  async findChannelByRequest(origin: NodeId, requestId: string) {
    for (const c of this.#channels.values()) {
      if (c.origin === origin && c.requestId === requestId) return structuredClone(c);
    }
    return null;
  }
  async listChannels(filter: { memberId?: string } = {}) {
    return [...this.#channels.values()]
      .filter((c) => filter.memberId === undefined || c.localMemberId === filter.memberId)
      .map((c) => structuredClone(c));
  }

  async getMessage(direction: StoredMessage['direction'], id: string) {
    const found = this.#messageIds.get(`${direction}|${id}`);
    return found ? structuredClone(found) : null;
  }
  async saveMessage(m: StoredMessage) {
    const key = `${m.direction}|${m.id}`;
    if (this.#messageIds.has(key)) return false;
    const copy = structuredClone(m);
    this.#messageIds.set(key, copy);
    const list = this.#messages.get(m.channelId) ?? [];
    list.push(copy);
    this.#messages.set(m.channelId, list);
    return true;
  }
  async listMessages(channelId: string) {
    return (this.#messages.get(channelId) ?? []).map((m) => structuredClone(m));
  }

  async saveInboundIntent(origin: NodeId, intent: Intent) {
    const key = `${origin}|${intent.id}`;
    const latestExpiry = Math.max(this.#intents.get(key)?.latestExpiry ?? 0, Date.parse(intent.expiresAt));
    this.#intents.set(key, { origin, intent: structuredClone(intent), latestExpiry });
  }

  #liveIntent(key: string) {
    const entry = this.#intents.get(key);
    if (!entry || Date.parse(entry.intent.expiresAt) > Date.now()) return entry;
    // An edit can expire before an earlier broadcast. Retire its content but continue
    // rejecting delayed copies of the older snapshot for the rest of their lifetime.
    if (entry.latestExpiry > Date.now()) this.#retainMarker(key, entry.latestExpiry);
    this.#intents.delete(key);
    return undefined;
  }
  async getInboundIntent(origin: NodeId, id: string) {
    const entry = this.#liveIntent(`${origin}|${id}`);
    return entry ? structuredClone(entry.intent) : null;
  }
  async deleteInboundIntent(origin: NodeId, id: string) {
    return this.#intents.delete(`${origin}|${id}`);
  }
  async listInboundIntents() {
    const active = [];
    for (const key of this.#intents.keys()) {
      const entry = this.#liveIntent(key);
      if (entry) active.push({ origin: entry.origin, intent: structuredClone(entry.intent) });
    }
    return active;
  }

  #retainMarker(key: string, untilMs: number) {
    const now = Date.now();
    if (now >= this.#nextSweep) {
      for (const [k, until] of this.#withdrawals) if (until <= now) this.#withdrawals.delete(k);
      this.#nextSweep = now + 60_000;
    }
    this.#withdrawals.set(key, Math.max(this.#withdrawals.get(key) ?? 0, untilMs));
  }

  async markIntentWithdrawn(origin: NodeId, id: string, untilMs: number) {
    const key = `${origin}|${id}`;
    this.#retainMarker(key, Math.max(this.#intents.get(key)?.latestExpiry ?? 0, untilMs));
  }

  async isIntentWithdrawn(origin: NodeId, id: string) {
    const key = `${origin}|${id}`;
    this.#liveIntent(key);
    if ((this.#withdrawals.get(key) ?? 0) > Date.now()) return true;
    this.#withdrawals.delete(key);
    return false;
  }

  async addFeedback(peer: NodeId, events: FeedbackEvent[]) {
    const added: FeedbackEvent[] = [];
    for (const event of events) {
      const key = JSON.stringify(event.id !== undefined
        ? [peer, 'id', event.id]
        : [peer, 'legacy', event.type, event.channelId, event.intentId, event.handle, event.at]);
      if (this.#feedbackIds.has(key)) continue;
      this.#feedbackIds.add(key);
      this.feedback.push({ peer, event: structuredClone(event) });
      added.push(event);
    }
    return added;
  }
}
