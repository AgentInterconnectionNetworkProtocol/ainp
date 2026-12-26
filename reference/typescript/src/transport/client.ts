/**
 * Outbound side: signed HTTP calls to peer nodes plus a manifest cache (spec §5.2, §5.3).
 */
import type { KeyObject } from 'node:crypto';
import { AINP_VERSION, MANIFEST_PATH } from '../protocol/constants.ts';
import { AinpError } from '../protocol/errors.ts';
import type { Manifest, NodeId } from '../protocol/types.ts';
import { assertManifest, assertPeerResponse } from '../protocol/validate.ts';
import { signRequest } from '../crypto/signing.ts';

export interface ClientOptions {
  self: NodeId;
  key: { id: string; privateKey: KeyObject };
  /** Allow local HTTP origins (localhost, 127.0.0.1, [::1]). Development only (§4.1). */
  allowInsecureLocalhost?: boolean;
  manifestTtlMs?: number;
  /** Maximum number of cached peer manifests (LRU). Defaults to 1,000. */
  maxManifests?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_MANIFEST_BYTES = 256 * 1024;

async function readManifest(res: Response): Promise<unknown> {
  const tooLarge = () => new AinpError('bad_request', 'manifest exceeds 256 KiB');
  if (Number(res.headers.get('content-length')) > MAX_MANIFEST_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!res.body) throw new AinpError('bad_request', 'missing manifest');
  // Check the actual decoded stream as well as Content-Length. Leaving this loop
  // early cancels the stream, including for chunked or compressed responses.
  let received = 0;
  const chunks: Uint8Array[] = [];
  try {
    for await (const chunk of res.body) {
      received += chunk.byteLength;
      if (received > MAX_MANIFEST_BYTES) throw tooLarge();
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof AinpError) throw error;
    throw new AinpError('internal', 'manifest transfer interrupted', { retryable: true });
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new AinpError('bad_request', 'invalid manifest JSON');
  }
}

function transportUrl(value: string, allowInsecureLocalhost: boolean): URL {
  const u = typeof value === 'string' && URL.parse(value);
  if (!u || !/^https?:\/\/[^/]+/i.test(value) || /[\s\\?#]/.test(value) || /^https?:\/\/[^/]*@/i.test(value)) {
    throw new AinpError('bad_request', 'expected a web URL without credentials, query or fragment');
  }
  if (u.protocol !== 'https:' && !(allowInsecureLocalhost && LOCAL_HOSTS.has(u.hostname))) {
    throw new AinpError('bad_request', 'AINP requires HTTPS outside local development');
  }
  return u;
}

export function normalizeNodeId(nodeId: string, allowInsecureLocalhost = false): NodeId {
  const u = transportUrl(nodeId, allowInsecureLocalhost);
  if (u.pathname !== '/' || !/^https?:\/\/[^/]+\/?$/i.test(nodeId)) {
    throw new AinpError('bad_request', 'node id must be an origin without a path');
  }
  return u.origin;
}

export function normalizeEndpoint(endpoint: string, allowInsecureLocalhost = false): string {
  return transportUrl(endpoint, allowInsecureLocalhost).href.replace(/\/+$/, '');
}

export class AinpClient {
  readonly self: NodeId;
  #key: { id: string; privateKey: KeyObject };
  #fetch: typeof fetch;
  #ttl: number;
  #maxManifests: number;
  #timeout: number;
  #insecure: boolean;
  #manifests = new Map<NodeId, { manifest: Manifest; fetchedAt: number }>();

  constructor(opts: ClientOptions) {
    this.self = normalizeNodeId(opts.self, opts.allowInsecureLocalhost);
    this.#key = opts.key;
    this.#fetch = opts.fetch ?? fetch;
    this.#ttl = opts.manifestTtlMs ?? 10 * 60_000;
    this.#maxManifests = opts.maxManifests ?? 1000;
    if (!Number.isSafeInteger(this.#maxManifests) || this.#maxManifests < 1) {
      throw new RangeError('invalid manifest cache capacity');
    }
    this.#timeout = opts.timeoutMs ?? 10_000;
    this.#insecure = !!opts.allowInsecureLocalhost;
  }

  normalize(nodeId: string): NodeId {
    return normalizeNodeId(nodeId, this.#insecure);
  }

  /** Fetch (and cache) a peer's manifest. The manifest MUST declare the node id it was fetched from. */
  async getManifest(nodeId: string, opts: { refresh?: boolean; keyId?: string } = {}): Promise<Manifest> {
    const node = this.normalize(nodeId);
    const cached = this.#manifests.get(node);
    // An unfamiliar key id bypasses a stale key set. A cold lookup needs just one request.
    if (!opts.refresh && cached && Date.now() - cached.fetchedAt < this.#ttl &&
        (opts.keyId === undefined || cached.manifest.keys.some((key) => key.id === opts.keyId))) {
      // Move the hit to the end without extending the key material's TTL.
      this.#manifests.delete(node);
      this.#manifests.set(node, cached);
      return structuredClone(cached.manifest);
    }

    const res = await this.#fetch(node + MANIFEST_PATH, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(this.#timeout),
    }).catch((e: unknown) => {
      throw new AinpError('internal', `cannot reach ${node}: ${(e as Error).message}`, { retryable: true });
    });
    if (!res.ok || res.redirected) {
      await res.body?.cancel().catch(() => {});
      if (res.redirected) throw new AinpError('unauthenticated', 'redirected manifest');
      throw new AinpError('not_found', `no AINP manifest at ${node}${MANIFEST_PATH} (HTTP ${res.status})`);
    }
    const manifest = await readManifest(res);
    assertManifest(manifest, node);
    // A public peer cannot opt itself into the local HTTP exception.
    manifest.endpoint = normalizeEndpoint(manifest.endpoint, this.#insecure && LOCAL_HOSTS.has(new URL(node).hostname));
    this.#manifests.delete(node);
    this.#manifests.set(node, { manifest: structuredClone(manifest), fetchedAt: Date.now() });
    if (this.#manifests.size > this.#maxManifests) this.#manifests.delete(this.#manifests.keys().next().value!);
    return manifest;
  }

  /** Signed JSON call to `<peer endpoint><path>`. Throws AinpError on any non-2xx. */
  async call<T>(
    peer: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    query?: Record<string, string | string[] | number | undefined>,
  ): Promise<T> {
    const manifest = await this.getManifest(peer);
    if (!path.startsWith('/') || /[\\?#\s]/.test(path)) throw new AinpError('bad_request', 'invalid API path');
    const url = new URL(manifest.endpoint + path);
    if (url.href !== manifest.endpoint + path) throw new AinpError('bad_request', 'non-canonical API path');
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined) continue;
      if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
      else url.searchParams.set(k, String(v));
    }
    const payload = body === undefined ? '' : JSON.stringify(body);
    const headers = signRequest(
      { method, pathAndQuery: url.pathname + url.search, receiver: manifest.node, sender: this.self, body: payload },
      this.#key,
    );
    const res = await this.#fetch(url, {
      method,
      redirect: 'error',
      headers: {
        ...headers,
        accept: 'application/json',
        ...(payload ? { 'content-type': 'application/json; charset=utf-8' } : {}),
        'user-agent': `ainp-reference/${AINP_VERSION}`,
      },
      body: payload || undefined,
      signal: AbortSignal.timeout(this.#timeout),
    }).catch((e: unknown) => {
      throw new AinpError('internal', `request to ${manifest.node} failed: ${(e as Error).message}`, { retryable: true });
    });
    if (res.redirected) throw new AinpError('unauthenticated', 'redirected peer response');
    const json: unknown = await res.json().catch(() => undefined);
    if (!res.ok) throw AinpError.fromBody(res.status, json);
    assertPeerResponse(json, method, path, this.self, manifest.node, body, url.searchParams);
    return json as T;
  }
}
