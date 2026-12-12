/**
 * AinpNode — a complete AINP v0.1 node: manifest, signed transport, intent / channel /
 * directory / feedback profiles. A platform plugs in through `PlatformAdapter` and drives its
 * own members' actions through the public methods below.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { deriveHandle, handleAuthority, nodeAuthority } from '../crypto/handles.ts';
import { exportPublicKey, generateNodeKey, importPublicKey, type NodeKeyPair } from '../crypto/keys.ts';
import { NonceCache, readSignatureHeaders, verifySignature } from '../crypto/signing.ts';
import { scrubContacts, scrubIntentFields, scrubLocalCard } from '../privacy/scrub.ts';
import {
  AINP_VERSION,
  HEADERS,
  MANIFEST_PATH,
  MAX_CANDIDATES,
  PROFILES,
  type ProfileName,
} from '../protocol/constants.ts';
import { AinpError } from '../protocol/errors.ts';
import type {
  Candidate,
  Card,
  Channel,
  DirectoryQuery,
  DirectoryResponse,
  FeedbackEvent,
  FeedbackRequest,
  HelloRequest,
  HelloResponse,
  Intent,
  Manifest,
  Message,
  NodeId,
  NodePolicy,
  OpenChannelRequest,
  OpenChannelResponse,
  SendMessageRequest,
  SubmitIntentRequest,
  SubmitIntentResponse,
  UpdateChannelRequest,
} from '../protocol/types.ts';
import {
  assertCard, assertFeedback, assertHello, assertLimit, assertMessage, assertMessageText,
  assertOpenChannel, assertSubmitIntent, assertUpdateChannel, isHandle, parseDirectoryQuery,
} from '../protocol/validate.ts';
import { AinpClient, normalizeEndpoint, normalizeNodeId } from '../transport/client.ts';
import { RateLimiter, type RateLimits } from '../transport/rate-limit.ts';
import type { LocalCard, PlatformAdapter } from './adapter.ts';
import { MemoryStore, type AinpStore, type ChannelRecord, type PeerRecord } from './store.ts';

export interface AinpNodeOptions {
  /** HTTPS origin identifying this node, e.g. `https://opcmenu.com`. */
  node: string;
  name: string;
  description?: string;
  homepage?: string;
  logo?: string;
  /** Base URL of the AINP API. Defaults to `<node>/ainp/v1`. */
  endpoint?: string;
  key?: NodeKeyPair;
  /** Secret used to derive pairwise handles. MUST be stable and private. */
  handleSecret: string;
  adapter: PlatformAdapter;
  store?: AinpStore;
  policy?: Partial<NodePolicy>;
  profiles?: ProfileName[];
  intentTypes?: string[];
  locales?: string[];
  contact?: { email?: string; url?: string };
  /** For `allowlist` peering: decide whether to accept a node that says hello. */
  acceptPeer?: (manifest: Manifest) => boolean | Promise<boolean>;
  rateLimits?: Partial<RateLimits>;
  allowInsecureLocalhost?: boolean;
  fetch?: typeof fetch;
  logger?: (line: string) => void;
}

export interface IntentDraft {
  type: string;
  title: string;
  detail?: string;
  tags?: string[];
  locale?: string;
  location?: Intent['location'];
  visibility?: Intent['visibility'];
  ttlHours?: number;
  extensions?: Record<string, unknown>;
}

export interface BroadcastResult {
  intent: Omit<Intent, 'requester'> & { requester: LocalCard };
  results: { peer: NodeId; candidates?: Candidate[]; error?: { code: string; message: string } }[];
}

const MAX_BODY_BYTES = 256 * 1024;
const PROFILE_OF_ROUTE: Record<string, ProfileName> = {
  hello: 'core',
  intents: 'intent',
  directory: 'directory',
  channels: 'channel',
  feedback: 'feedback',
};

function nowIso(): string {
  return new Date().toISOString();
}

function compareVersion(a: string, b: string): number {
  const [am = 0, an = 0] = a.split('.').map(Number);
  const [bm = 0, bn = 0] = b.split('.').map(Number);
  return am - bm || an - bn;
}

function emptyStats(): PeerRecord['stats'] {
  return {
    intentsSent: 0,
    intentsReceived: 0,
    candidatesReceived: 0,
    channelsOpened: 0,
    channelsReplied: 0,
    channelsReceived: 0,
    reports: 0,
  };
}

/** Keep only protocol fields and scrub contact details from free text (spec §6.2, §12.2). */
export function sanitizeCard(card: Card): Card {
  const out = { ...scrubLocalCard(card), handle: card.handle };
  assertCard(out);
  return out;
}

function cleanReasons(reasons: string[]): string[] {
  return reasons.slice(0, 5).map((text) => Array.from(scrubContacts(text)).slice(0, 200).join(''));
}

function requireMember(memberId: string): void {
  if (typeof memberId !== 'string' || !memberId.trim()) throw new AinpError('member_unavailable', 'a signed-in member is required');
}

function toChannel(c: Channel): Channel {
  const { id, host, origin, from, to, intentId, state, createdAt, updatedAt } = c;
  return { id, host, origin, from, to, ...(intentId ? { intentId } : {}), state, createdAt, updatedAt };
}

export class AinpNode {
  readonly id: NodeId;
  readonly endpoint: string;
  readonly store: AinpStore;
  readonly client: AinpClient;
  readonly policy: NodePolicy;
  #opts: AinpNodeOptions;
  #key: NodeKeyPair;
  #profiles: ProfileName[];
  #nonces = new NonceCache();
  #limiter: RateLimiter;
  #endpointPath: string;
  #log: (line: string) => void;

  // Per-key sequencing avoids duplicate side effects when retries arrive together. Distributed
  // stores also need transactional uniqueness and an idempotent inbox (see integration guide).
  #pending = new Map<string, Promise<void>>();

  async #serial<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.#pending.get(key) ?? Promise.resolve();
    const result = previous.then(run);
    const tail = result.then(() => {}, () => {});
    this.#pending.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.#pending.get(key) === tail) this.#pending.delete(key);
    }
  }

  constructor(opts: AinpNodeOptions) {
    this.#opts = opts;
    this.id = normalizeNodeId(opts.node, opts.allowInsecureLocalhost);
    if (!opts.handleSecret?.trim()) throw new AinpError('bad_request', 'a private handle secret is required');
    this.endpoint = normalizeEndpoint(opts.endpoint ?? `${this.id}/ainp/v1`, opts.allowInsecureLocalhost);
    this.#endpointPath = new URL(this.endpoint).pathname.replace(/\/+$/, '');
    this.#key = opts.key ?? generateNodeKey();
    this.store = opts.store ?? new MemoryStore();
    this.#profiles = (opts.profiles ?? PROFILES).filter((p) => p !== 'directory' || opts.adapter.searchDirectory);
    if (!this.#profiles.includes('core')) this.#profiles.unshift('core');
    this.policy = {
      peering: 'open',
      maxCandidatesPerIntent: 10,
      channelAcceptance: 'member_consent',
      ...opts.policy,
    };
    assertLimit(this.policy.maxCandidatesPerIntent, 'policy.maxCandidatesPerIntent');
    this.#limiter = new RateLimiter(opts.rateLimits);
    this.#log = opts.logger ?? (() => {});
    this.client = new AinpClient({
      self: this.id,
      key: this.#key,
      allowInsecureLocalhost: opts.allowInsecureLocalhost,
      fetch: opts.fetch,
    });
  }

  // =========================================================================
  // Manifest & HTTP server
  // =========================================================================

  manifest(): Manifest {
    const o = this.#opts;
    return {
      ainp: AINP_VERSION,
      node: this.id,
      name: o.name,
      ...(o.description ? { description: o.description } : {}),
      ...(o.homepage ? { homepage: o.homepage } : {}),
      ...(o.logo ? { logo: o.logo } : {}),
      endpoint: this.endpoint,
      profiles: Object.fromEntries(this.#profiles.map((p) => [p, AINP_VERSION])),
      keys: [{ id: this.#key.id, alg: 'Ed25519', publicKey: exportPublicKey(this.#key.publicKey) }],
      ...(o.intentTypes ? { intentTypes: o.intentTypes } : {}),
      ...(o.locales ? { locales: o.locales } : {}),
      policy: this.policy,
      ...(o.contact ? { contact: o.contact } : {}),
      updatedAt: nowIso(),
    };
  }

  /** A `node:http` request listener; mount it in any Node HTTP stack. */
  readonly handler = (req: IncomingMessage, res: ServerResponse): void => {
    this.#dispatch(req, res).catch((e: unknown) => {
      const err = e instanceof AinpError ? e : new AinpError('internal', 'internal error');
      if (!(e instanceof AinpError)) this.#log(`[${this.#opts.name}] internal error: ${(e as Error)?.stack ?? e}`);
      if (!res.headersSent) this.#send(res, err.status, err.toBody());
      else res.end();
    });
  };

  listen(port: number, host = '127.0.0.1'): Promise<Server> {
    const server = createServer(this.handler);
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve(server));
    });
  }

  #send(res: ServerResponse, status: number, body?: unknown): void {
    const payload = body === undefined ? '' : JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      [HEADERS.version]: AINP_VERSION,
    });
    res.end(payload);
  }

  async #readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY_BYTES) throw new AinpError('bad_request', 'request body too large');
      chunks.push(chunk as Buffer);
    }
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
    } catch {
      throw new AinpError('bad_request', 'invalid UTF-8 body');
    }
  }

  async #dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = URL.parse(req.url ?? '/', 'http://local');
    if (!url) throw new AinpError('bad_request', 'invalid URL');
    const method = (req.method ?? 'GET').toUpperCase();

    if (url.pathname === MANIFEST_PATH && method === 'GET') {
      res.setHeader('access-control-allow-origin', '*');
      return this.#send(res, 200, this.manifest());
    }
    if (!url.pathname.startsWith(this.#endpointPath + '/')) throw new AinpError('not_found', 'no such route');

    let parts: string[];
    try {
      parts = url.pathname.slice(this.#endpointPath.length + 1).split('/').map(decodeURIComponent);
    } catch {
      throw new AinpError('bad_request', 'invalid path encoding');
    }
    const profile = PROFILE_OF_ROUTE[parts[0] ?? ''];
    if (!profile || parts.includes('') || !Object.hasOwn(PROFILE_OF_ROUTE, parts[0]!)) throw new AinpError('not_found', 'no such route');
    if (!this.#profiles.includes(profile)) {
      throw new AinpError('unsupported_profile', `this node does not implement the ${profile} profile`);
    }

    const raw = await this.#readBody(req);
    const peer = await this.#authenticate(req, method, raw);
    if (parts[0] !== 'hello') await this.#authorize(peer);

    let body: unknown = undefined;
    if (raw) {
      if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new AinpError('bad_request', 'expected application/json');
      }
      try {
        body = JSON.parse(raw);
      } catch {
        throw new AinpError('bad_request', 'body is not valid JSON');
      }
    }

    const route = `${method} ${parts.map((p, i) => (i === 1 && parts[0] !== 'directory' ? ':' : p)).join('/')}`;
    switch (route) {
      case 'POST hello':
        return this.#send(res, 200, await this.#onHello(peer, body as HelloRequest));
      case 'POST intents': {
        assertSubmitIntent(body);
        const input = body;
        const out = await this.#serial(`intent:${peer.node}|${input.intent.id}`, () => this.#onIntent(peer, input));
        return this.#send(res, 200, out);
      }
      case 'DELETE intents/:': {
        const intentId = parts[1]!;
        const deleted = await this.#serial(`intent:${peer.node}|${intentId}`, async () => {
          const prev = await this.store.getInboundIntent(peer.node, intentId);
          if (prev?.visibility === 'broadcast') await this.#opts.adapter.onIntentWithdrawn?.({ origin: peer.node, intentId });
          return this.store.deleteInboundIntent(peer.node, intentId);
        });
        return this.#send(res, 200, { deleted });
      }
      case 'GET directory/cards':
        return this.#send(res, 200, await this.#onDirectory(peer, url.searchParams));
      case 'POST channels': {
        assertOpenChannel(body);
        const input = body;
        const out = await this.#serial(`open:${peer.node}|${input.requestId}`, () => this.#onOpenChannel(peer, input));
        return this.#send(res, out.created ? 201 : 200, { channel: out.channel } satisfies OpenChannelResponse);
      }
      case 'GET channels/:':
        return this.#send(res, 200, { channel: toChannel(await this.#peerChannel(peer, parts[1]!)) });
      case 'POST channels/:/messages':
        return this.#send(res, 202, await this.#serial(`channel:${parts[1]}`, () => this.#onMessage(peer, parts[1]!, body as SendMessageRequest)));
      case 'PATCH channels/:':
        return this.#send(res, 200, await this.#serial(`channel:${parts[1]}`, () => this.#onChannelUpdate(peer, parts[1]!, body as UpdateChannelRequest)));
      case 'POST feedback':
        return this.#send(res, 202, await this.#onFeedback(peer, body as FeedbackRequest));
      default:
        throw new AinpError('not_found', `no route for ${method} ${url.pathname}`);
    }
  }

  // =========================================================================
  // Authentication & authorization (spec §5.3, §5.6)
  // =========================================================================

  async #authenticate(req: IncomingMessage, method: string, body: string): Promise<{ node: NodeId; manifest: Manifest }> {
    const { version, sender: raw, keyId, timestamp, nonce, signature } = readSignatureHeaders(req.headers);
    const sender = this.client.normalize(raw);
    if (sender !== raw) throw new AinpError('unauthenticated', 'AINP-Node must be a canonical origin');

    let manifest = await this.client.getManifest(sender);
    let key = manifest.keys.find((k) => k.id === keyId);
    if (!key) {
      manifest = await this.client.getManifest(sender, { refresh: true }); // key rotation
      key = manifest.keys.find((k) => k.id === keyId);
    }
    if (!key) throw new AinpError('unauthenticated', `unknown key ${keyId} for ${sender}`);
    if (key.notAfter && Date.parse(key.notAfter) <= Date.now()) throw new AinpError('unauthenticated', 'signing key expired');

    const ok = verifySignature(
      { method, pathAndQuery: req.url ?? '/', receiver: this.id, sender, timestamp, nonce, body, version },
      signature,
      importPublicKey(key.publicKey),
    );
    if (!ok) throw new AinpError('unauthenticated', 'bad signature');
    if (!this.#nonces.check(sender, nonce)) throw new AinpError('unauthenticated', 'replayed nonce');
    return { node: sender, manifest };
  }

  async #authorize(peer: { node: NodeId; manifest: Manifest }): Promise<PeerRecord> {
    const rec = await this.store.getPeer(peer.node);
    if (rec?.status === 'accepted') return rec;
    if (rec?.status === 'rejected' || this.policy.peering === 'allowlist') {
      throw new AinpError('peer_not_allowed', `${peer.node} is not an accepted peer of ${this.id}`, {
        exits: [{ title: 'Send POST /hello and wait for the operator to accept the peering', action: 'hello' }],
      });
    }
    const created: PeerRecord = { node: peer.node, manifest: peer.manifest, status: 'accepted', since: nowIso(), stats: emptyStats() };
    await this.store.savePeer(created);
    return created;
  }

  async #bumpStats(node: NodeId, patch: Partial<PeerRecord['stats']>): Promise<void> {
    await this.#serial(`stats:${node}`, async () => {
      const rec = await this.store.getPeer(node);
      if (!rec) return;
      for (const [k, v] of Object.entries(patch)) rec.stats[k as keyof PeerRecord['stats']] += v ?? 0;
      await this.store.savePeer(rec);
    });
  }

  #commonProfiles(manifest: Manifest): HelloResponse['profiles'] {
    const out: HelloResponse['profiles'] = {};
    for (const p of this.#profiles) {
      const theirs = manifest.profiles[p];
      if (theirs) out[p] = compareVersion(theirs, AINP_VERSION) < 0 ? theirs : AINP_VERSION;
    }
    return out;
  }

  #limit(peer: NodeId, bucket: keyof RateLimits): void {
    const retryAfter = this.#limiter.take(peer, bucket);
    if (retryAfter > 0) {
      throw new AinpError('rate_limited', `too many ${bucket} from ${peer}`, {
        retryAfter,
        exits: [{ title: `Retry after ${retryAfter}s`, action: 'retry_after' }],
      });
    }
  }

  async #cardFor(memberId: string, peer: NodeId): Promise<Card | null> {
    requireMember(memberId);
    const local = await this.#opts.adapter.getPublicCard(memberId);
    if (!local) return null;
    const handle = deriveHandle(this.#opts.handleSecret, this.id, peer, memberId);
    await this.store.rememberHandle(handle, memberId, peer);
    return sanitizeCard({ ...local, handle });
  }

  /** Resolve a handle that this node issued to `peer`. Handles issued to other peers are rejected. */
  async #resolveLocalHandle(handle: string, peer: NodeId): Promise<string> {
    const rec = isHandle(handle) && handleAuthority(handle) === nodeAuthority(this.id) ? await this.store.resolveHandle(handle) : null;
    if (!rec || rec.peer !== peer) throw new AinpError('handle_unknown', `handle ${handle} is not known to ${this.id}`);
    return rec.memberId;
  }

  // =========================================================================
  // Inbound handlers
  // =========================================================================

  async #onHello(peer: { node: NodeId; manifest: Manifest }, body: HelloRequest | undefined): Promise<HelloResponse> {
    assertHello(body, peer.node);
    const existing = await this.store.getPeer(peer.node);
    let status: PeerRecord['status'];
    if (existing?.status === 'rejected') status = 'rejected';
    else if (this.policy.peering === 'open') status = 'accepted';
    else status = (await this.#opts.acceptPeer?.(peer.manifest)) ? 'accepted' : 'pending';
    await this.store.savePeer({
      node: peer.node,
      manifest: peer.manifest,
      status,
      since: existing?.since ?? nowIso(),
      stats: existing?.stats ?? emptyStats(),
    });
    this.#log(`[${this.#opts.name}] hello from ${peer.manifest.name} (${peer.node}) → ${status}`);
    return { status, node: this.id, profiles: status === 'rejected' ? {} : this.#commonProfiles(peer.manifest) };
  }

  async #onIntent(peer: { node: NodeId }, body: SubmitIntentRequest): Promise<SubmitIntentResponse> {
    const intent = scrubIntentFields({ ...body.intent, requester: sanitizeCard(body.intent.requester) });
    if (handleAuthority(intent.requester.handle) !== nodeAuthority(peer.node)) {
      throw new AinpError('bad_request', 'intent.requester.handle must be issued by the sending node');
    }
    this.#limit(peer.node, 'intents');
    const limit = Math.min(body.maxCandidates ?? MAX_CANDIDATES, this.policy.maxCandidatesPerIntent);

    const previous = await this.store.getInboundIntent(peer.node, intent.id);
    if (previous && previous.requester.handle !== intent.requester.handle) {
      throw new AinpError('conflict', 'intent is already associated with another requester');
    }

    const matches = await this.#opts.adapter.matchIntent(intent, { peer: peer.node, limit });
    const candidates: Candidate[] = [];
    for (const m of [...matches].sort((a, b) => b.score - a.score)) {
      if (candidates.length >= limit) break;
      if (!Number.isFinite(m.score)) continue;
      const card = await this.#cardFor(m.memberId, peer.node);
      if (!card || candidates.some((c) => c.card.handle === card.handle)) continue;
      candidates.push({
        card,
        score: Math.round(Math.min(1, Math.max(0, m.score)) * 1000) / 1000,
        ...(m.reasons?.length ? { reasons: cleanReasons(m.reasons) } : {}),
      });
    }
    if (intent.visibility === 'broadcast') {
      await this.#opts.adapter.onIntentBroadcast?.({ origin: peer.node, intent });
    } else if (previous?.visibility === 'broadcast') {
      await this.#opts.adapter.onIntentWithdrawn?.({ origin: peer.node, intentId: intent.id });
    }
    await this.store.saveInboundIntent(peer.node, intent);
    if (!previous) await this.#bumpStats(peer.node, { intentsReceived: 1 });
    this.#log(`[${this.#opts.name}] intent ${intent.id} from ${peer.node} → ${candidates.length} candidates`);
    return { intentId: intent.id, candidates, expiresAt: intent.expiresAt };
  }

  async #onDirectory(peer: { node: NodeId }, params: URLSearchParams): Promise<DirectoryResponse> {
    const adapter = this.#opts.adapter;
    if (!adapter.searchDirectory) throw new AinpError('unsupported_profile', 'directory is not enabled on this node');
    this.#limit(peer.node, 'directory');
    const query = parseDirectoryQuery(params);
    const { limit } = query;
    const page = await adapter.searchDirectory(query, { peer: peer.node, limit });
    const cards: Card[] = [];
    for (const id of page.memberIds.slice(0, limit)) {
      const c = await this.#cardFor(id, peer.node);
      if (c) cards.push(c);
    }
    return { cards, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
  }

  async #onOpenChannel(peer: { node: NodeId }, req: OpenChannelRequest): Promise<{ channel: Channel; created: boolean }> {
    if (handleAuthority(req.from.handle) !== nodeAuthority(peer.node)) {
      throw new AinpError('bad_request', 'from.handle must be issued by the sending node');
    }
    const existing = await this.store.findChannelByRequest(peer.node, req.requestId);
    if (existing) {
      await this.#checkRetry(existing, req);
      return { channel: toChannel(existing), created: false };
    }

    const memberId = await this.#resolveLocalHandle(req.to, peer.node);
    this.#limit(peer.node, 'channels');
    const adapter = this.#opts.adapter;
    const from = sanitizeCard(req.from);
    if (!(await adapter.getPublicCard(memberId)) ||
        (adapter.canContact && !await adapter.canContact({ memberId, peer: peer.node, from }))) {
      throw new AinpError('member_unavailable', 'member cannot receive this request');
    }

    const now = nowIso();
    const record: ChannelRecord = {
      id: `ch_${randomBytes(16).toString('base64url')}`,
      host: this.id,
      origin: peer.node,
      from,
      to: req.to,
      ...(req.intentId ? { intentId: req.intentId } : {}),
      state: 'pending',
      createdAt: now,
      updatedAt: now,
      role: 'host',
      localMemberId: memberId,
      peer: peer.node,
      remoteCard: from,
      requestId: req.requestId,
    };
    const opener: Message = {
      id: openerId(peer.node, req.requestId),
      channelId: record.id,
      from: req.from.handle,
      text: req.opener.text,
      sentAt: now,
    };
    const related = req.intentId ? await this.store.getInboundIntent(peer.node, req.intentId) : null;
    const intent = related?.requester.handle === from.handle ? related : null;
    const decision = await this.#opts.adapter.onChannelRequest({
      channel: toChannel(record),
      memberId,
      opener,
      ...(intent ? { intent } : {}),
    });
    record.state = decision === 'open' && this.policy.channelAcceptance === 'member_consent' ? 'pending' : decision;
    await this.store.saveChannel(record);
    await this.store.saveMessage({ ...opener, direction: 'in', host: this.id });
    await this.#bumpStats(peer.node, { channelsReceived: 1 });
    this.#log(`[${this.#opts.name}] channel ${record.id} from ${peer.node} → ${record.state}`);
    return { channel: toChannel(record), created: true };
  }

  async #checkRetry(ch: ChannelRecord, req: OpenChannelRequest) {
    const opener = await this.store.getMessage(ch.role === 'host' ? 'in' : 'out', openerId(ch.origin, req.requestId));
    if (ch.to !== req.to || ch.from.handle !== req.from.handle || ch.intentId !== req.intentId || opener?.text !== req.opener.text) {
      throw new AinpError('conflict', 'requestId already used for a different introduction');
    }
  }

  async #peerChannel(peer: { node: NodeId }, id: string): Promise<ChannelRecord> {
    const ch = await this.store.getChannel(id);
    if (!ch || ch.peer !== peer.node) throw new AinpError('not_found', `channel ${id} not found`);
    return ch;
  }

  async #onMessage(peer: { node: NodeId }, id: string, body: SendMessageRequest | undefined) {
    const input = body?.message;
    assertMessage(input);
    const msg: Message = {
      id: input.id, channelId: input.channelId, from: input.from, text: input.text, sentAt: input.sentAt,
    };
    if (msg.channelId !== id) throw new AinpError('bad_request', 'message.channelId does not match the path');
    const ch = await this.#peerChannel(peer, id);
    const remoteHandle = ch.role === 'host' ? ch.from.handle : ch.to;
    if (msg.from !== remoteHandle) throw new AinpError('bad_request', 'message.from is not a participant of this channel');
    if (ch.state !== 'open') {
      throw new AinpError('channel_not_open', `channel is ${ch.state}`, {
        exits: ch.state === 'pending' ? [{ title: 'Wait for the member to accept the channel', action: 'wait' }] : [],
      });
    }
    return this.#serial(`in:${msg.id}`, async () => {
      const old = await this.store.getMessage('in', msg.id);
      if (old) {
        if (old.channelId !== id || old.from !== msg.from || old.text !== msg.text) {
          throw new AinpError('conflict', 'message id already used for different content');
        }
        return { accepted: true, duplicate: true };
      }
      this.#limit(peer.node, 'messages');
      await this.#opts.adapter.onMessage({
        channel: toChannel(ch),
        memberId: ch.localMemberId,
        message: msg,
        ...(ch.remoteCard ? { remote: ch.remoteCard } : {}),
      });
      await this.store.saveMessage({ ...msg, direction: 'in', host: ch.host });
      if (ch.role === 'origin' && !ch.remoteReplied) {
        ch.remoteReplied = true;
        await this.store.saveChannel(ch);
        await this.#bumpStats(peer.node, { channelsReplied: 1 });
      }
      return { accepted: true };
    });
  }

  async #onChannelUpdate(peer: { node: NodeId }, id: string, body: UpdateChannelRequest | undefined) {
    const ch = await this.#peerChannel(peer, id);
    assertUpdateChannel(body);
    const next = body.state;
    // Only the host side decides acceptance; either side may close (spec §8.2).
    const allowed =
      next === 'closed'
        ? ch.state === 'pending' || ch.state === 'open'
        : ch.role === 'origin' && ch.state === 'pending';
    if (!allowed) {
      if (ch.state === next) return { channel: toChannel(ch) }; // idempotent repeat
      throw new AinpError('conflict', `cannot move channel from ${ch.state} to ${next}`);
    }
    ch.state = next;
    ch.updatedAt = nowIso();
    await this.#opts.adapter.onChannelState?.({
      channel: toChannel(ch),
      memberId: ch.localMemberId,
      ...(body?.reason ? { reason: body.reason } : {}),
    });
    await this.store.saveChannel(ch);
    return { channel: toChannel(ch) };
  }

  async #onFeedback(peer: { node: NodeId }, body: FeedbackRequest | undefined) {
    assertFeedback(body);
    const { events } = body;
    await this.store.addFeedback(peer.node, events);
    const reports = events.filter((e) => e.type === 'report.spam' || e.type === 'report.abuse').length;
    if (reports) await this.#bumpStats(peer.node, { reports });
    await this.#opts.adapter.onFeedback?.({ peer: peer.node, events });
    return { accepted: events.length };
  }

  // =========================================================================
  // Local API — called by the platform on behalf of its own members
  // =========================================================================

  /** Introduce this node to a peer (spec §5.6). */
  async hello(peerNode: string, message?: string): Promise<HelloResponse> {
    const node = this.client.normalize(peerNode);
    const manifest = await this.client.getManifest(node, { refresh: true });
    const res = await this.client.call<HelloResponse>(node, 'POST', '/hello', {
      manifestUrl: this.id + MANIFEST_PATH,
      ...(message ? { message } : {}),
    } satisfies HelloRequest);
    const existing = await this.store.getPeer(node);
    // Outbound acceptance never grants reciprocal access without local approval.
    let status = res.status;
    if (existing?.status === 'rejected') status = 'rejected';
    else if (status === 'accepted' && this.policy.peering === 'allowlist' && !(await this.#opts.acceptPeer?.(manifest))) {
      status = 'pending';
    }
    await this.store.savePeer({
      node,
      manifest,
      status,
      since: existing?.since ?? nowIso(),
      stats: existing?.stats ?? emptyStats(),
    });
    return res;
  }

  async peers(): Promise<PeerRecord[]> {
    return this.store.listPeers();
  }

  async #prepareIntent(memberId: string, draft: IntentDraft, intentId?: string): Promise<BroadcastResult['intent']> {
    requireMember(memberId);
    const local = await this.#opts.adapter.getPublicCard(memberId);
    if (!local) throw new AinpError('member_unavailable', 'member has no public card');
    const now = Date.now();
    const ttl = draft.ttlHours ?? 72;
    const expires = new Date(now + ttl * 3600_000);
    if (!Number.isFinite(ttl) || !Number.isFinite(expires.getTime()) || expires.getTime() <= now) {
      throw new AinpError('bad_request', 'ttlHours must produce a future expiry');
    }
    const fields = scrubIntentFields(draft);
    return {
      id: intentId ?? `in_${randomUUID().replaceAll('-', '')}`,
      type: fields.type,
      title: fields.title,
      ...(fields.detail ? { detail: fields.detail } : {}),
      ...(fields.tags?.length ? { tags: fields.tags } : {}),
      ...(fields.locale ? { locale: fields.locale } : {}),
      ...(fields.location ? { location: fields.location } : {}),
      ...(fields.extensions ? { extensions: fields.extensions } : {}),
      requester: scrubLocalCard(local),
      visibility: fields.visibility ?? 'match_only',
      createdAt: new Date(now).toISOString(),
      expiresAt: expires.toISOString(),
    };
  }

  async #submit(peer: NodeId, memberId: string, prepared: BroadcastResult['intent'], maxCandidates?: number) {
    const handle = deriveHandle(this.#opts.handleSecret, this.id, peer, memberId);
    const intent: Intent = { ...prepared, requester: { ...prepared.requester, handle } };
    const request = { intent, maxCandidates };
    assertSubmitIntent(request);
    await this.store.rememberHandle(handle, memberId, peer);
    const res = await this.client.call<SubmitIntentResponse>(peer, 'POST', '/intents', request);
    await this.#bumpStats(peer, { intentsSent: 1, candidatesReceived: res.candidates.length });
    const candidates = res.candidates.map(({ card, score, reasons }) => ({
      card: sanitizeCard(card), score, ...(reasons?.length ? { reasons: cleanReasons(reasons) } : {}),
    }));
    return { intent, intentId: res.intentId, candidates, expiresAt: res.expiresAt };
  }

  /** Submit one intent to one peer and get its candidates (intent profile, spec §7). */
  async submitIntent(peerNode: string, memberId: string, draft: IntentDraft, opts: { maxCandidates?: number; intentId?: string } = {}) {
    const prepared = await this.#prepareIntent(memberId, draft, opts.intentId);
    return this.#submit(this.client.normalize(peerNode), memberId, prepared, opts.maxCandidates);
  }

  /** Fan out one immutable snapshot. Each peer gets its own handle and independent result. */
  async broadcastIntent(memberId: string, draft: IntentDraft, opts: { peers?: string[]; maxCandidates?: number } = {}): Promise<BroadcastResult> {
    if (opts.maxCandidates !== undefined) assertLimit(opts.maxCandidates);
    const intent = await this.#prepareIntent(memberId, draft);
    const targets = opts.peers?.map((p) => this.client.normalize(p)) ??
      (await this.store.listPeers()).filter((p) => p.status === 'accepted' && p.manifest.profiles.intent).map((p) => p.node);
    const results = await Promise.all([...new Set(targets)].map(async (peer) => {
      try {
        const r = await this.#submit(peer, memberId, intent, opts.maxCandidates);
        return { peer, candidates: r.candidates };
      } catch (e) {
        const err = e instanceof AinpError ? e : new AinpError('internal', 'could not submit intent');
        return { peer, error: { code: err.code, message: err.message } };
      }
    }));
    return { intent, results };
  }

  /** Withdraw an intent from a peer. */
  async withdrawIntent(peerNode: string, intentId: string): Promise<boolean> {
    const r = await this.client.call<{ deleted: boolean }>(peerNode, 'DELETE', `/intents/${encodeURIComponent(intentId)}`);
    return r.deleted;
  }

  /** Browse a peer's opt-in directory (directory profile, spec §9). */
  async searchDirectory(peerNode: string, query: DirectoryQuery = {}): Promise<DirectoryResponse> {
    const page = await this.client.call<DirectoryResponse>(peerNode, 'GET', '/directory/cards', undefined, {
      q: query.q,
      tags: query.tags,
      roles: query.roles,
      cursor: query.cursor,
      limit: query.limit,
    });
    return { cards: page.cards.map(sanitizeCard), nextCursor: page.nextCursor };
  }

  #peerForHandle(handle: string, peers: PeerRecord[]): PeerRecord {
    const authority = handleAuthority(handle);
    const peer = peers.find((p) => nodeAuthority(p.node) === authority);
    if (!peer) throw new AinpError('handle_unknown', `no peer node hosts ${handle}; say hello to it first`);
    if (peer.status !== 'accepted') throw new AinpError('peer_not_allowed', `${peer.node} has not accepted peering`);
    return peer;
  }

  /** Open a channel from a local member to a remote handle (channel profile, spec §8). */
  async openChannel(
    memberId: string,
    toHandle: string,
    openerText: string,
    opts: { intentId?: string; remoteCard?: Card; requestId?: string } = {},
  ): Promise<ChannelRecord> {
    if (!isHandle(toHandle)) throw new AinpError('bad_request', `not a handle: ${toHandle}`);
    assertMessageText(openerText, 'opener.text');
    if (opts.remoteCard && opts.remoteCard.handle !== toHandle) throw new AinpError('bad_request', 'remote card does not match recipient');
    const remoteCard = opts.remoteCard && sanitizeCard(opts.remoteCard);
    const peer = this.#peerForHandle(toHandle, await this.store.listPeers());
    if (!peer.manifest.profiles.channel) throw new AinpError('unsupported_profile', `${peer.node} does not support channels`);
    const from = await this.#cardFor(memberId, peer.node);
    if (!from) throw new AinpError('member_unavailable', `member ${memberId} has no public card`);

    const requestId = opts.requestId ?? randomUUID();
    const req: OpenChannelRequest = {
      requestId,
      from,
      to: toHandle,
      ...(opts.intentId ? { intentId: opts.intentId } : {}),
      opener: { text: openerText },
    };
    assertOpenChannel(req);
    return this.#serial(`open:${this.id}|${requestId}`, async () => {
      const existing = await this.store.findChannelByRequest(this.id, requestId);
      if (existing) {
        await this.#checkRetry(existing, req);
        return existing;
      }
      const res = await this.client.call<OpenChannelResponse>(peer.node, 'POST', '/channels', req);
      if (await this.store.getChannel(res.channel.id)) throw new AinpError('conflict', 'channel id already in use');
      const record: ChannelRecord = {
        ...toChannel(res.channel),
        from,
        role: 'origin',
        localMemberId: memberId,
        peer: peer.node,
        requestId,
        ...(remoteCard ? { remoteCard } : {}),
      };
      await this.store.saveChannel(record);
      await this.store.saveMessage({
        id: openerId(this.id, requestId),
        channelId: record.id,
        from: from.handle,
        text: openerText,
        sentAt: res.channel.createdAt,
        direction: 'out',
        host: record.host,
      });
      await this.#bumpStats(peer.node, { channelsOpened: 1 });
      return record;
    });
  }

  async #ownChannel(channelId: string, memberId: string): Promise<ChannelRecord> {
    requireMember(memberId);
    const ch = await this.store.getChannel(channelId);
    if (!ch || ch.localMemberId !== memberId) throw new AinpError('not_found', `channel ${channelId} not found`);
    return ch;
  }

  /** Host side: the local member accepts or declines a pending channel. */
  async respondToChannel(channelId: string, memberId: string, decision: 'open' | 'declined', reason?: string): Promise<ChannelRecord> {
    const ch = await this.#ownChannel(channelId, memberId);
    if (ch.role !== 'host') throw new AinpError('conflict', 'only the host side can accept or decline');
    if (decision !== 'open' && decision !== 'declined') throw new AinpError('bad_request', 'invalid decision');
    if (ch.state === decision) return ch;
    if (ch.state !== 'pending') throw new AinpError('conflict', `channel is already ${ch.state}`);
    await this.client.call(ch.peer, 'PATCH', `/channels/${encodeURIComponent(ch.id)}`, { state: decision, ...(reason ? { reason } : {}) });
    ch.state = decision;
    ch.updatedAt = nowIso();
    await this.store.saveChannel(ch);
    return ch;
  }

  /** Either side: close a channel. */
  async closeChannel(channelId: string, memberId: string, reason?: string): Promise<ChannelRecord> {
    const ch = await this.#ownChannel(channelId, memberId);
    if (ch.state === 'closed' || ch.state === 'declined') return ch;
    await this.client.call(ch.peer, 'PATCH', `/channels/${encodeURIComponent(ch.id)}`, { state: 'closed', ...(reason ? { reason } : {}) });
    ch.state = 'closed';
    ch.updatedAt = nowIso();
    await this.store.saveChannel(ch);
    return ch;
  }

  /** Send a message from a local member into a channel. Replying to a pending request accepts it. */
  async sendMessage(channelId: string, memberId: string, text: string, opts: { messageId?: string } = {}): Promise<Message> {
    assertMessageText(text);
    const id = opts.messageId ?? randomUUID();
    return this.#serial(`out:${id}`, async () => {
      let ch = await this.#ownChannel(channelId, memberId);
      const previous = await this.store.getMessage('out', id);
      if (previous) {
        if (previous.channelId !== channelId || previous.text !== text) {
          throw new AinpError('conflict', 'message id already used for different content');
        }
        const { direction, host, ...message } = previous;
        return message;
      }
      const message: Message = {
        id,
        channelId: ch.id,
        from: ch.role === 'origin' ? ch.from.handle : ch.to,
        text,
        sentAt: nowIso(),
      };
      assertMessage(message);
      if (ch.role === 'host' && ch.state === 'pending') ch = await this.respondToChannel(ch.id, memberId, 'open');
      if (ch.state !== 'open') throw new AinpError('channel_not_open', `channel is ${ch.state}`);
      await this.client.call(ch.peer, 'POST', `/channels/${encodeURIComponent(ch.id)}/messages`, { message } satisfies SendMessageRequest);
      await this.store.saveMessage({ ...message, direction: 'out', host: ch.host });
      return message;
    });
  }

  async channels(memberId: string): Promise<ChannelRecord[]> {
    requireMember(memberId);
    return this.store.listChannels({ memberId });
  }

  async messages(channelId: string, memberId: string) {
    await this.#ownChannel(channelId, memberId);
    return this.store.listMessages(channelId);
  }

  /** Send outcome signals to a peer (feedback profile, spec §10). */
  async sendFeedback(peerNode: string, events: FeedbackEvent[]): Promise<void> {
    assertFeedback({ events });
    const cleaned = events.map((event) => event.note ? { ...event, note: scrubContacts(event.note) } : event);
    await this.client.call(peerNode, 'POST', '/feedback', { events: cleaned } satisfies FeedbackRequest);
  }

  /** Per-peer quality signals (spec §10.3, non-normative): reply rate of channels we opened. */
  async peerStats(): Promise<{ node: NodeId; name: string; replyRate: number | null; stats: PeerRecord['stats'] }[]> {
    return (await this.store.listPeers()).map((p) => ({
      node: p.node,
      name: p.manifest.name,
      replyRate: p.stats.channelsOpened ? p.stats.channelsReplied / p.stats.channelsOpened : null,
      stats: p.stats,
    }));
  }
}

/** Deterministic id of the opener message, identical on both sides (spec §8.3). */
export function openerId(origin: NodeId, requestId: string): string {
  return `opener_${createHash('sha256').update(`${origin}|${requestId}`).digest('base64url').slice(0, 22)}`;
}
