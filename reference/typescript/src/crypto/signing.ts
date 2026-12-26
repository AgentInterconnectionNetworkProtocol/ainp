/**
 * Request signing (spec §5.3).
 *
 * Every node-to-node request is signed with the sender's Ed25519 node key over:
 *
 *   AINP/<version>
 *   <METHOD>
 *   <path-and-query>
 *   <receiver node id>
 *   <sender node id>
 *   <timestamp>
 *   <nonce>
 *   <base64url(sha256(body))>
 *
 * Binding the receiver's node id prevents a captured request from being replayed against a
 * different node; timestamp + nonce prevent replay against the same node.
 */
import { createHash, randomBytes, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';
import { AINP_VERSION, HEADERS, MAX_CLOCK_SKEW_SECONDS } from '../protocol/constants.ts';
import { AinpError } from '../protocol/errors.ts';
import { assertVersion, isBase64Url } from '../protocol/validate.ts';

export interface SignInput {
  version?: string;
  method: string;
  pathAndQuery: string;
  receiver: string;
  sender: string;
  timestamp: number;
  nonce: string;
  body: string;
}

export function bodyDigest(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('base64url');
}

export function signingString(i: SignInput): string {
  return [
    `AINP/${i.version ?? AINP_VERSION}`,
    i.method.toUpperCase(),
    i.pathAndQuery,
    i.receiver,
    i.sender,
    String(i.timestamp),
    i.nonce,
    bodyDigest(i.body),
  ].join('\n');
}

export function newNonce(): string {
  return randomBytes(16).toString('base64url');
}

/** Produce the AINP signature headers for an outgoing request. */
export function signRequest(
  input: Omit<SignInput, 'timestamp' | 'nonce'> & { timestamp?: number; nonce?: string },
  key: { id: string; privateKey: KeyObject },
): Record<string, string> {
  const full: SignInput = {
    ...input,
    timestamp: input.timestamp ?? Math.floor(Date.now() / 1000),
    nonce: input.nonce ?? newNonce(),
  };
  const sig = edSign(null, Buffer.from(signingString(full), 'utf8'), key.privateKey).toString('base64url');
  return {
    [HEADERS.version]: full.version ?? AINP_VERSION,
    [HEADERS.node]: full.sender,
    [HEADERS.key]: key.id,
    [HEADERS.timestamp]: String(full.timestamp),
    [HEADERS.nonce]: full.nonce,
    [HEADERS.signature]: sig,
  };
}

export function verifySignature(input: SignInput, signature: string, publicKey: KeyObject): boolean {
  if (!isBase64Url(signature, 64, true) || !isBase64Url(input.nonce, 16)) return false;
  try {
    return edVerify(null, Buffer.from(signingString(input), 'utf8'), publicKey, Buffer.from(signature, 'base64url'));
  } catch {
    return false;
  }
}

export function timestampFresh(ts: number, now = Math.floor(Date.now() / 1000)): boolean {
  return Number.isSafeInteger(ts) && Math.abs(now - ts) <= MAX_CLOCK_SKEW_SECONDS;
}

/** Parse the exact signed header values before doing discovery or a key lookup. */
export function readSignatureHeaders(headers: Record<string, string | string[] | undefined>) {
  const required = (name: string): string => {
    const value = headers[name];
    if (typeof value !== 'string' || !value || value.includes(',')) {
      throw new AinpError('unauthenticated', `missing or repeated ${name}`);
    }
    return value;
  };
  const version = required(HEADERS.version);
  const sender = required(HEADERS.node);
  const keyId = required(HEADERS.key);
  const stamp = required(HEADERS.timestamp);
  const nonce = required(HEADERS.nonce);
  const signature = required(HEADERS.signature);
  if (!/^\d+\.\d+$/.test(version) || URL.parse(sender)?.origin !== sender) {
    throw new AinpError('unauthenticated', 'invalid protocol version or sender origin');
  }
  assertVersion(version);
  const timestamp = Number(stamp);
  if (!timestampFresh(timestamp) || String(timestamp) !== stamp) {
    throw new AinpError('unauthenticated', 'invalid or stale timestamp');
  }
  if (keyId.length > 64 || !isBase64Url(nonce, 16) || !isBase64Url(signature, 64, true)) {
    throw new AinpError('unauthenticated', 'invalid signing headers');
  }
  return { version, sender, keyId, timestamp, nonce, signature };
}

/** Remembers nonces for the skew window so a signed request cannot be replayed. */
export class NonceCache {
  #seen = new Map<string, number>();
  #capacity: number;

  constructor(capacity = 100_000) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('invalid nonce cache capacity');
    this.#capacity = capacity;
  }

  /** Returns false for replays. Never evict a live nonce to admit another request. */
  check(node: string, nonce: string, now = Math.floor(Date.now() / 1000)): boolean {
    // Insertion order is expiry order. The clock skew boundary is inclusive.
    for (const [oldest, expires] of this.#seen) {
      if (expires >= now) break;
      this.#seen.delete(oldest);
    }
    const key = `${node}\u0000${nonce}`;
    if (this.#seen.has(key)) return false;
    if (this.#seen.size >= this.#capacity) {
      const retryAfter = this.#seen.values().next().value! - now + 1;
      throw new AinpError('rate_limited', 'replay cache at capacity', { retryAfter });
    }
    this.#seen.set(key, now + 2 * MAX_CLOCK_SKEW_SECONDS);
    return true;
  }
}
