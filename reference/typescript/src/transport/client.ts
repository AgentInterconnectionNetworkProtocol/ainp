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
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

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
  #timeout: number;
  #insecure: boolean;
  #manifests = new Map<NodeId, { manifest: Manifest; fetchedAt: number }>();

  constructor(opts: ClientOptions) {
    this.self = normalizeNodeId(opts.self, opts.allowInsecureLocalhost);
    this.#key = opts.key;
    this.#fetch = opts.fetch ?? fetch;
    this.#ttl = opts.manifestTtlMs ?? 10 * 60_000;
    this.#timeout = opts.timeoutMs ?? 10_000;
    this.#insecure = !!opts.allowInsecureLocalhost;
  }

  normalize(nodeId: string): NodeId {
    return normalizeNodeId(nodeId, this.#insecure);
  }

  /** Fetch (and cache) a peer's manifest. The manifest MUST declare the node id it was fetched from. */
  async getManifest(nodeId: string, opts: { refresh?: boolean } = {}): Promise<Manifest> {
    const node = this.normalize(nodeId);
    const cached = this.#manifests.get(node);
    if (!opts.refresh && cached && Date.now() - cached.fetchedAt < this.#ttl) return structuredClone(cached.manifest);

    const res = await this.#fetch(node + MANIFEST_PATH, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(this.#timeout),
    }).catch((e: unknown) => {
      throw new AinpError('internal', `cannot reach ${node}: ${(e as Error).message}`, { retryable: true });
    });
    if (!res.ok) throw new AinpError('not_found', `no AINP manifest at ${node}${MANIFEST_PATH} (HTTP ${res.status})`);
    if (res.redirected) throw new AinpError('unauthenticated', 'redirected manifest');
    const manifest: unknown = await res.json().catch(() => {
      throw new AinpError('bad_request', 'invalid manifest JSON');
    });
    assertManifest(manifest, node);
    // A public peer cannot opt itself into the local HTTP exception.
    manifest.endpoint = normalizeEndpoint(manifest.endpoint, this.#insecure && LOCAL_HOSTS.has(new URL(node).hostname));
    this.#manifests.set(node, { manifest: structuredClone(manifest), fetchedAt: Date.now() });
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
