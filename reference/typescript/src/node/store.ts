/**
 * Storage abstraction for node state. The in-memory implementation is enough for the demo and
 * tests; production nodes implement `AinpStore` on top of their own database.
 */
import type { Card, Channel, FeedbackEvent, Intent, Manifest, Message, NodeId } from '../protocol/types.ts';

export interface PeerRecord {
  node: NodeId;
  manifest: Manifest;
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

  addFeedback(peer: NodeId, events: FeedbackEvent[]): Promise<void>;
}

export class MemoryStore implements AinpStore {
  #handles = new Map<string, { memberId: string; peer: NodeId }>();
  #peers = new Map<NodeId, PeerRecord>();
  #channels = new Map<string, ChannelRecord>();
  #messages = new Map<string, StoredMessage[]>();
  #messageIds = new Map<string, StoredMessage>();
  #intents = new Map<string, { origin: NodeId; intent: Intent }>();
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
    this.#intents.set(`${origin}|${intent.id}`, { origin, intent: structuredClone(intent) });
  }
  async getInboundIntent(origin: NodeId, id: string) {
    const r = this.#intents.get(`${origin}|${id}`);
    if (r && Date.parse(r.intent.expiresAt) <= Date.now()) {
      this.#intents.delete(`${origin}|${id}`);
      return null;
    }
    return r ? structuredClone(r.intent) : null;
  }
  async deleteInboundIntent(origin: NodeId, id: string) {
    return this.#intents.delete(`${origin}|${id}`);
  }
  async listInboundIntents() {
    for (const [key, { intent }] of this.#intents) {
      if (Date.parse(intent.expiresAt) <= Date.now()) this.#intents.delete(key);
    }
    return [...this.#intents.values()].map((r) => structuredClone(r));
  }

  async addFeedback(peer: NodeId, events: FeedbackEvent[]) {
    for (const event of events) this.feedback.push({ peer, event });
  }
}
