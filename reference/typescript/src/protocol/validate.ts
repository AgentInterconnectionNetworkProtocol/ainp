/**
 * Dependency-free wire validation for AINP 0.1. Ignore unknown fields (§5.4)
 * but check known fields before passing data to an adapter or storing it.
 */
import { AINP_VERSION, INTENT_TYPES, MAX_CANDIDATES, MAX_MESSAGE_CHARS } from './constants.ts';
import { AinpError } from './errors.ts';
import type {
  Card, DirectoryQuery, FeedbackEventType, FeedbackRequest, HelloRequest, Intent, Manifest,
  Message, OpenChannelRequest, SubmitIntentRequest, UpdateChannelRequest,
} from './types.ts';

const HANDLE_RE = /^[A-Za-z0-9_-]{8,64}@(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::\d{1,5})?$/;
const PRIVATE_TYPE_RE = /^x-[a-z0-9][a-z0-9_-]{0,47}$/;
const FEEDBACK_TYPES: ReadonlySet<string> = new Set<FeedbackEventType>([
  'candidate.viewed', 'channel.accepted', 'channel.declined', 'channel.replied',
  'deal.completed', 'report.spam', 'report.abuse',
]);

function fail(msg: string): never {
  throw new AinpError('bad_request', msg);
}

function object(v: unknown, field: string): asserts v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(`${field} must be an object`);
}

function str(v: unknown, field: string, max = Infinity, required = true): asserts v is string {
  if (typeof v !== 'string') fail(`${field} must be a string`);
  if (required && !v.trim()) fail(`${field} must not be empty`);
  if (v.length > max && Array.from(v).length > max) fail(`${field} exceeds ${max} characters`);
}

function optionalString(v: unknown, field: string, max = Infinity): void {
  if (v !== undefined) str(v, field, max, false);
}

function optionalBoolean(v: unknown, field: string): void {
  if (v !== undefined && typeof v !== 'boolean') fail(`${field} must be a boolean`);
}

function strArray(v: unknown, field: string, maxItems = Infinity, maxLen = Infinity): void {
  if (v === undefined) return;
  if (!Array.isArray(v) || v.length > maxItems) fail(`${field} must be an array of strings within its size limit`);
  for (const s of v) str(s, `${field}[]`, maxLen);
}

function webUrl(v: unknown, field: string, httpsOnly = false): URL {
  str(v, field);
  const u = URL.parse(v);
  if (!u || /[\s\\]/.test(v) || !/^https?:\/\//i.test(v) || u.username || u.password || (httpsOnly && u.protocol !== 'https:')) {
    fail(`${field} must be an absolute ${httpsOnly ? 'HTTPS' : 'web'} URL without credentials`);
  }
  return u;
}

function time(v: unknown, field: string): number {
  str(v, field);
  // Date.parse accepts date-only strings and silently rolls dates like February 30 into March.
  const millis = Date.parse(v);
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|\+00:00)$/.test(v)
    || !Number.isFinite(millis) || new Date(millis).toISOString().slice(0, 10) !== v.slice(0, 10)) {
    fail(`${field} must be an RFC 3339 UTC timestamp`);
  }
  return millis;
}

function location(v: unknown, field: string): void {
  if (v === undefined) return;
  object(v, field);
  optionalString(v.city, `${field}.city`, 80);
  optionalString(v.region, `${field}.region`, 80);
  if (v.country !== undefined && (typeof v.country !== 'string' || !/^[A-Z]{2}$/.test(v.country))) {
    fail(`${field}.country must be a two-letter country code`);
  }
  optionalBoolean(v.remote, `${field}.remote`);
}

export function assertLimit(v: unknown, field = 'maxCandidates'): asserts v is number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MAX_CANDIDATES) {
    fail(`${field} must be an integer in 1..${MAX_CANDIDATES}`);
  }
}

/** Node's base64url decoder also accepts non-canonical and padded encodings. */
export function isBase64Url(v: unknown, minBytes: number, exact = false): v is string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]+$/.test(v)) return false;
  const bytes = Buffer.from(v, 'base64url');
  return (exact ? bytes.length === minBytes : bytes.length >= minBytes) && bytes.toString('base64url') === v;
}

export function assertVersion(v: unknown): asserts v is string {
  if (typeof v !== 'string' || !/^\d+\.\d+$/.test(v) || v.split('.')[0] !== AINP_VERSION.split('.')[0]) {
    throw new AinpError('unsupported_version', `incompatible protocol version, this node speaks ${AINP_VERSION}`);
  }
}

function profiles(v: unknown, coreRequired: boolean): void {
  object(v, 'profiles');
  if (coreRequired && v.core === undefined) throw new AinpError('unsupported_profile', 'missing core profile');
  for (const version of Object.values(v)) {
    if (typeof version !== 'string' || !/^\d+\.\d+$/.test(version)) fail('invalid profile version');
  }
}

export function assertManifest(m: unknown, expectedNode: string): asserts m is Manifest {
  object(m, 'manifest');
  if (m.node !== expectedNode) throw new AinpError('unauthenticated', 'manifest node does not match its origin');
  assertVersion(m.ainp);
  profiles(m.profiles, true);
  str(m.name, 'name', 80);
  optionalString(m.description, 'description', 500);
  if (m.homepage !== undefined) webUrl(m.homepage, 'homepage');
  if (m.logo !== undefined) webUrl(m.logo, 'logo');
  str(m.endpoint, 'endpoint'); // The transport enforces HTTPS and the local development exception.
  if (!Array.isArray(m.keys) || !m.keys.length) fail('manifest must provide at least one key');
  const ids = new Set<string>();
  for (const key of m.keys) {
    object(key, 'key');
    str(key.id, 'key.id', 64);
    if (ids.has(key.id)) fail('duplicate manifest key id');
    ids.add(key.id);
    if (key.alg !== 'Ed25519' || !isBase64Url(key.publicKey, 32, true)) fail('invalid Ed25519 key');
    if (key.notAfter !== undefined) time(key.notAfter, 'key.notAfter');
  }
  strArray(m.intentTypes, 'intentTypes');
  strArray(m.locales, 'locales');
  object(m.policy, 'policy');
  if (m.policy.peering !== 'open' && m.policy.peering !== 'allowlist') fail('invalid peering policy');
  if (m.policy.channelAcceptance !== 'auto' && m.policy.channelAcceptance !== 'member_consent') fail('invalid acceptance policy');
  assertLimit(m.policy.maxCandidatesPerIntent, 'policy.maxCandidatesPerIntent');
  if (m.policy.termsUrl !== undefined) webUrl(m.policy.termsUrl, 'policy.termsUrl');
  if (m.contact !== undefined) {
    object(m.contact, 'contact');
    if (m.contact.email !== undefined) {
      str(m.contact.email, 'contact.email');
      if (!/^[^\s@]+@[^\s@]+$/.test(m.contact.email)) fail('invalid contact.email');
    }
    if (m.contact.url !== undefined) webUrl(m.contact.url, 'contact.url');
  }
  time(m.updatedAt, 'updatedAt');
}

export function assertHello(body: unknown, sender: string): asserts body is HelloRequest {
  object(body, 'hello');
  if (body.manifestUrl !== undefined && webUrl(body.manifestUrl, 'manifestUrl').origin !== sender) {
    fail('manifestUrl must be on the sender origin');
  }
  optionalString(body.message, 'message', 500);
}

export function isHandle(v: unknown): v is string {
  return typeof v === 'string' && HANDLE_RE.test(v) && URL.canParse('https://' + v.split('@')[1]);
}

export function assertHandle(v: unknown, field = 'handle'): asserts v is string {
  if (!isHandle(v)) fail(`${field} must look like <opaque>@<node-authority>`);
}

export function assertCard(c: unknown, field = 'card'): asserts c is Card {
  object(c, field);
  assertHandle(c.handle, `${field}.handle`);
  str(c.displayName, `${field}.displayName`, 80);
  if (c.avatarUrl !== undefined) webUrl(c.avatarUrl, `${field}.avatarUrl`, true);
  if (c.profileUrl !== undefined) webUrl(c.profileUrl, `${field}.profileUrl`);
  optionalString(c.headline, `${field}.headline`, 200);
  optionalString(c.bio, `${field}.bio`, 2000);
  optionalString(c.canOffer, `${field}.canOffer`, 2000);
  optionalString(c.seeking, `${field}.seeking`, 2000);
  strArray(c.roles, `${field}.roles`, 32, 64);
  strArray(c.tags, `${field}.tags`, 32, 64);
  strArray(c.languages, `${field}.languages`);
  location(c.location, `${field}.location`);
  if (c.verified !== undefined) {
    object(c.verified, `${field}.verified`);
    optionalBoolean(c.verified.phone, `${field}.verified.phone`);
    optionalBoolean(c.verified.identity, `${field}.verified.identity`);
    optionalString(c.verified.organization, `${field}.verified.organization`);
  }
  if (c.updatedAt !== undefined) time(c.updatedAt, `${field}.updatedAt`);
}

export function assertIntent(i: unknown): asserts i is Intent {
  object(i, 'intent');
  str(i.id, 'intent.id', 128);
  str(i.type, 'intent.type', 50);
  if (!INTENT_TYPES.some((type) => type === i.type) && !PRIVATE_TYPE_RE.test(i.type)) {
    fail('intent.type must be a registered type or x-<name>');
  }
  str(i.title, 'intent.title', 200);
  optionalString(i.detail, 'intent.detail', 4000);
  strArray(i.tags, 'intent.tags', 32, 64);
  optionalString(i.locale, 'intent.locale');
  location(i.location, 'intent.location');
  if (i.extensions !== undefined) object(i.extensions, 'intent.extensions');
  if (i.visibility !== 'match_only' && i.visibility !== 'broadcast') fail('invalid intent.visibility');
  assertCard(i.requester, 'intent.requester');
  const created = time(i.createdAt, 'intent.createdAt');
  const expires = time(i.expiresAt, 'intent.expiresAt');
  if (expires <= created) fail('intent.expiresAt must be after createdAt');
  if (expires <= Date.now()) fail('intent has already expired');
}

export function assertSubmitIntent(body: unknown): asserts body is SubmitIntentRequest {
  object(body, 'body');
  assertIntent(body.intent);
  if (body.maxCandidates !== undefined) assertLimit(body.maxCandidates);
}

export function assertMessageText(text: unknown, field = 'message.text'): asserts text is string {
  str(text, field, MAX_MESSAGE_CHARS);
}

export function assertOpenChannel(r: unknown): asserts r is OpenChannelRequest {
  object(r, 'body');
  str(r.requestId, 'requestId', 128);
  assertCard(r.from, 'from');
  assertHandle(r.to, 'to');
  if (r.intentId !== undefined) str(r.intentId, 'intentId', 128);
  object(r.opener, 'opener');
  assertMessageText(r.opener.text, 'opener.text');
}

export function assertUpdateChannel(body: unknown): asserts body is UpdateChannelRequest {
  object(body, 'body');
  if (body.state !== 'open' && body.state !== 'declined' && body.state !== 'closed') {
    fail('state must be open, declined or closed');
  }
  optionalString(body.reason, 'reason', 500);
}

function channelId(v: unknown, field: string): asserts v is string {
  str(v, field, 128);
  if (Array.from(v).length < 16) fail(`${field} must contain at least 16 characters`);
}

export function assertMessage(m: unknown): asserts m is Message {
  object(m, 'message');
  str(m.id, 'message.id', 128);
  channelId(m.channelId, 'message.channelId');
  assertHandle(m.from, 'message.from');
  assertMessageText(m.text);
  time(m.sentAt, 'message.sentAt');
}

export function parseDirectoryQuery(params: URLSearchParams): DirectoryQuery & { limit: number } {
  for (const key of ['limit', 'cursor', 'q']) {
    if (params.getAll(key).length > 1) fail(`${key} must not repeat`);
  }
  const raw = params.get('limit') ?? '20';
  if (!/^\d+$/.test(raw)) fail('limit must be an integer');
  const limit = Number(raw);
  assertLimit(limit, 'limit');
  const tags = params.getAll('tags');
  const roles = params.getAll('roles');
  const q = params.get('q');
  const cursor = params.get('cursor');
  return {
    limit,
    ...(q ? { q } : {}),
    ...(cursor ? { cursor } : {}),
    ...(tags.length ? { tags } : {}),
    ...(roles.length ? { roles } : {}),
  };
}

export function assertFeedback(body: unknown): asserts body is FeedbackRequest {
  object(body, 'body');
  if (!Array.isArray(body.events) || body.events.length < 1 || body.events.length > 100) {
    fail('events must be an array of 1..100 feedback events');
  }
  for (const event of body.events) {
    object(event, 'event');
    if (event.id !== undefined) str(event.id, 'event.id', 128);
    if (typeof event.type !== 'string' || !FEEDBACK_TYPES.has(event.type)) fail('invalid feedback type');
    if (event.intentId !== undefined) str(event.intentId, 'event.intentId', 128);
    if (event.channelId !== undefined) channelId(event.channelId, 'event.channelId');
    if (event.handle !== undefined) assertHandle(event.handle, 'event.handle');
    time(event.at, 'event.at');
    optionalString(event.note, 'event.note', 500);
  }
}

/** Validate successful peer responses before the node records a peer, a card or a channel. */
export function assertPeerResponse(
  response: unknown, method: string, path: string, self: string, peer: string, request: unknown, params: URLSearchParams,
): void {
  object(response, 'peer response');
  const authority = new URL(peer).host;
  const peerCard = (card: unknown) => {
    assertCard(card);
    if (!card.handle.endsWith('@' + authority)) fail('card was not issued by the responding node');
  };
  if (path === '/hello') {
    if (response.node !== peer) fail('hello response has the wrong node');
    if (typeof response.status !== 'string' || !['accepted', 'pending', 'rejected'].includes(response.status)) {
      fail('invalid hello status');
    }
    profiles(response.profiles, response.status === 'accepted');
  } else if (path === '/intents' && method === 'POST') {
    const submitted = request as SubmitIntentRequest;
    if (!submitted?.intent || response.intentId !== submitted.intent.id) fail('intent response has the wrong id');
    time(response.expiresAt, 'expiresAt');
    if (!Array.isArray(response.candidates) || response.candidates.length > (submitted.maxCandidates ?? MAX_CANDIDATES)) {
      fail('invalid candidates array');
    }
    for (const candidate of response.candidates) {
      object(candidate, 'candidate');
      peerCard(candidate.card);
      if (typeof candidate.score !== 'number' || !Number.isFinite(candidate.score) || candidate.score < 0 || candidate.score > 1) {
        fail('invalid candidate score');
      }
      strArray(candidate.reasons, 'reasons', 5, 200);
    }
  } else if (path.startsWith('/intents/') && method === 'DELETE') {
    if (typeof response.deleted !== 'boolean') fail('invalid withdrawal response');
  } else if (path === '/directory/cards') {
    if (!Array.isArray(response.cards) || response.cards.length > parseDirectoryQuery(params).limit) fail('invalid directory page');
    for (const card of response.cards) peerCard(card);
    optionalString(response.nextCursor, 'nextCursor');
  } else if (path === '/feedback') {
    const sent = request as FeedbackRequest;
    if (typeof response.accepted !== 'number' || response.accepted !== sent?.events?.length) fail('invalid feedback receipt');
  } else if (/^\/channels\/[^/]+\/messages$/.test(path)) {
    if (response.accepted !== true) fail('invalid message receipt');
    optionalBoolean(response.duplicate, 'duplicate');
  } else if (path === '/channels' || /^\/channels\/[^/]+$/.test(path)) {
    const ch = response.channel;
    object(ch, 'channel');
    channelId(ch.id, 'channel.id');
    str(ch.host, 'channel.host');
    str(ch.origin, 'channel.origin');
    if (!((ch.host === peer && ch.origin === self) || (ch.host === self && ch.origin === peer))) {
      fail('invalid channel participants');
    }
    assertCard(ch.from, 'from');
    assertHandle(ch.to, 'to');
    if (!ch.from.handle.endsWith('@' + new URL(ch.origin).host) || !ch.to.endsWith('@' + new URL(ch.host).host)) {
      fail('channel handles do not match their nodes');
    }
    if (ch.intentId !== undefined) str(ch.intentId, 'intentId', 128);
    time(ch.createdAt, 'channel.createdAt');
    time(ch.updatedAt, 'channel.updatedAt');
    if (typeof ch.state !== 'string' || !['pending', 'open', 'declined', 'closed'].includes(ch.state)) fail('invalid channel state');
    if (path === '/channels') {
      const open = request as OpenChannelRequest;
      if (ch.host !== peer || ch.to !== open?.to || ch.from.handle !== open?.from?.handle || ch.intentId !== open?.intentId) {
        fail('channel response does not match the request');
      }
    } else {
      if (path !== '/channels/' + encodeURIComponent(ch.id)) fail('wrong channel id');
      if (method === 'PATCH' && ch.state !== (request as UpdateChannelRequest)?.state) fail('unconfirmed channel update');
    }
  }
}
