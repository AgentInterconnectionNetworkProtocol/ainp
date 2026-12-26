import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DemoPlatform } from '../examples/demo-platform.ts';
import {
  AinpClient, AinpError, AinpNode, DEFAULT_RATE_LIMITS, MAX_CLOCK_SKEW_SECONDS, NonceCache,
  RateLimiter, exportPublicKey, generateNodeKey, type AinpNodeOptions, type NodeKeyPair, type PublicKeyInfo,
} from '../src/index.ts';

const origin = 'https://origin.example';
const current = generateNodeKey('current');
const platform = (node: string, key = current) => ({
  node, key, name: 'Test node', handleSecret: 'test', adapter: new DemoPlatform('test', []),
});
const client = (key = current) => new AinpClient({ self: origin, key, allowInsecureLocalhost: true });
async function listen(t: TestContext, port: number, options: Partial<AinpNodeOptions>) {
  const node = new AinpNode({
    ...platform('http://127.0.0.1:' + port, generateNodeKey()), allowInsecureLocalhost: true, ...options,
  });
  const server = await node.listen(port);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return node;
}

test('allowlist checks precede discovery on every route except POST /hello', async (t) => {
  let lookups = 0;
  const source = new AinpNode(platform(origin));
  const node = await listen(t, 7871, {
    policy: { peering: 'allowlist' },
    fetch: async () => { lookups++; return Response.json(source.manifest()); },
  });
  const api = client();
  for (const path of ['/intents', '/feedback', '/hello/other']) {
    await assert.rejects(api.call(node.id, 'POST', path, {}), { code: 'peer_not_allowed', status: 403 });
  }
  await assert.rejects(api.call(node.id, 'GET', '/hello'), { code: 'peer_not_allowed' });
  assert.equal(lookups, 0);
  await api.call(node.id, 'POST', '/hello', {});
  assert.equal((await node.store.getPeer(origin))?.status, 'pending');
  assert.equal(lookups, 1);
  await assert.rejects(client(generateNodeKey('other')).call(node.id, 'POST', '/intents', {}), { code: 'peer_not_allowed' });
  assert.equal(lookups, 1);
});

test('hello and feedback consume separate per-peer quotas with retry hints', async (t) => {
  let lookups = 0;
  const source = new AinpNode(platform(origin));
  const node = await listen(t, 7872, {
    rateLimits: { hello: 1, feedback: 1 },
    fetch: async () => { lookups++; return Response.json(source.manifest()); },
  });
  const api = client();
  const limited = (e: unknown) => e instanceof AinpError && e.code === 'rate_limited' &&
    e.status === 429 && e.retryable && (e.retryAfter ?? 0) > 0;
  await api.call(node.id, 'POST', '/hello', {});
  await assert.rejects(api.call(node.id, 'POST', '/hello', {}), limited);
  assert.equal(lookups, 1);
  const send = () => api.call(node.id, 'POST', '/feedback', { events: [{ at: new Date().toISOString(), type: 'report.spam' }] });
  await send();
  await assert.rejects(send(), limited);
  assert.equal((await node.store.getPeer(origin))?.stats.reports, 1);
});

test('fixed windows expire independently without resetting a live peer', () => {
  assert.equal(DEFAULT_RATE_LIMITS.hello, 20);
  assert.equal(DEFAULT_RATE_LIMITS.feedback, 60);
  const limiter = new RateLimiter({ hello: 1 }, 5000);
  assert.equal(limiter.take('a', 'hello', 0), 0);
  assert.equal(limiter.take('b', 'hello', 2000), 0);
  assert.equal(limiter.take('a', 'hello', 5000), 0);
  assert.equal(limiter.take('b', 'hello', 5000), 2);
  assert.equal(limiter.take('b', 'hello', 7000), 0);
  assert.equal(limiter.take('a', 'hello', 7000), 3);
});

test('manifest LRU promotes cache hits and successful refreshes, preserving entries on failed refresh', async () => {
  const seen: string[] = [];
  let offline = false;
  const api = new AinpClient({
    self: origin, key: current, maxManifests: 2,
    fetch: async (url) => {
      const node = new URL(String(url)).origin;
      seen.push(node);
      if (offline) return new Response(null, { status: 503 });
      return Response.json(new AinpNode(platform(node)).manifest());
    },
  });
  const [a, b, c] = ['https://a.example', 'https://b.example', 'https://c.example'] as const;
  await api.getManifest(a);
  await api.getManifest(b);
  await api.getManifest(a); // hit moves A after B
  await api.getManifest(c);
  await api.getManifest(a); // still cached
  assert.deepEqual(seen, [a, b, c]);
  await api.getManifest(c, { refresh: true }); // C now newer than A
  await api.getManifest(b);
  offline = true;
  await assert.rejects(api.getManifest(c, { refresh: true }), { code: 'not_found' });
  await api.getManifest(c);
  await api.getManifest(b);
  assert.deepEqual(seen, [a, b, c, c, b, c]);
});

test('manifest size is bounded on the response stream, including when no length is declared', async () => {
  const limit = 256 * 1024;
  const peer = 'https://peer.example';
  const json = JSON.stringify(new AinpNode(platform(peer)).manifest());
  const exactly = json + ' '.repeat(limit - Buffer.byteLength(json));
  let cancelled = false;
  let attempt = 0;
  const api = new AinpClient({
    self: origin, key: current,
    fetch: async () => {
      attempt++;
      if (attempt === 1) return new Response(json, { headers: { 'content-length': String(limit + 1) } });
      if (attempt === 2) {
        return new Response(new ReadableStream({
          start(ctrl) {
            ctrl.enqueue(Buffer.from(exactly));
            ctrl.enqueue(Buffer.from(' '));
          },
          cancel() { cancelled = true; },
        }));
      }
      return new Response(exactly);
    },
  });
  for (let i = 0; i < 2; i++) await assert.rejects(api.getManifest(peer), { code: 'bad_request' });
  assert.ok(cancelled);
  assert.equal((await api.getManifest(peer)).node, peer);
  assert.equal(attempt, 3);
});

test('saturated replay cache retains live entries and reclaims expired ones', () => {
  const cache = new NonceCache(2);
  const expires = 100 + 2 * MAX_CLOCK_SKEW_SECONDS;
  assert.ok(cache.check('a', 'one', 100));
  assert.ok(cache.check('b', 'one', 101));
  assert.throws(() => cache.check('a', 'two', expires), { code: 'rate_limited', retryAfter: 1 });
  assert.equal(cache.check('a', 'one', expires), false);
  assert.ok(cache.check('a', 'two', expires + 1));
  assert.equal(cache.check('b', 'one', expires + 1), false);
});

function publicInfo(key: NodeKeyPair, notAfter?: string): PublicKeyInfo {
  return { id: key.id, alg: 'Ed25519', publicKey: exportPublicKey(key.publicKey), notAfter };
}

test('manifest advertises only public rotation keys and validates all key ids before serving', () => {
  const opts = platform(origin);
  const previous = generateNodeKey('previous');
  const old = { ...publicInfo(previous), privateKey: 'not a public field' };
  const node = new AinpNode({ ...opts, additionalKeys: [old] });
  old.id = 'changed';
  const manifest = node.manifest();
  assert.equal(manifest.keys[1]?.id, 'previous');
  assert.ok(!JSON.stringify(manifest).includes('privateKey'));
  manifest.keys[1]!.id = 'other';
  assert.equal(node.manifest().keys[1]?.id, 'previous');
  for (const additionalKeys of [[publicInfo(current)], [old, old], [publicInfo(previous, 'invalid')]]) {
    assert.throws(() => new AinpNode({ ...opts, additionalKeys }), { code: 'bad_request' });
  }
});

test('a rolling deployment accepts old and new signatures but rejects expired rotation keys', async (t) => {
  const old = generateNodeKey('previous');
  const expired = generateNodeKey('expired');
  const source = new AinpNode({
    ...platform(origin),
    additionalKeys: [publicInfo(old, new Date(Date.now() + 60_000).toISOString()), publicInfo(expired, new Date(0).toISOString())],
  });
  const host = await listen(t, 7873, { fetch: async () => Response.json(source.manifest()) });
  for (const key of [old, current]) await client(key).call(host.id, 'POST', '/hello', {});
  await assert.rejects(client(expired).call(host.id, 'POST', '/hello', {}), { code: 'unauthenticated', status: 401 });
});

test('key rotation refreshes a cached manifest once and a later hello retires the old key', async (t) => {
  const previous = generateNodeKey('previous');
  let source = new AinpNode(platform(origin, previous));
  let lookups = 0;
  const host = await listen(t, 7874, {
    fetch: async () => { lookups++; return Response.json(source.manifest()); },
  });
  const feedback = { events: [{ type: 'channel.accepted', at: new Date().toISOString() }] };
  const old = client(previous), next = client();
  await old.call(host.id, 'POST', '/hello', {});
  assert.equal(lookups, 1);
  source = new AinpNode({ ...platform(origin), additionalKeys: [publicInfo(previous)] });
  await next.call(host.id, 'POST', '/feedback', feedback);
  await old.call(host.id, 'POST', '/feedback', feedback);
  assert.equal(lookups, 2);
  source = new AinpNode(platform(origin));
  await next.call(host.id, 'POST', '/hello', {});
  assert.equal(lookups, 3);
  await assert.rejects(old.call(host.id, 'POST', '/feedback', feedback), { code: 'unauthenticated' });
  assert.equal(lookups, 4);
});

test('a handshake awaiting local approval cannot overwrite a concurrent report', { timeout: 5000 }, async (t) => {
  const source = new AinpNode(platform(origin));
  let ready!: () => void, resume!: () => void;
  const waiting = new Promise<void>((resolve) => { ready = resolve; });
  const release = new Promise<void>((resolve) => { resume = resolve; });
  let approvals = 0;
  const host = await listen(t, 7875, {
    policy: { peering: 'allowlist' },
    fetch: async () => Response.json(source.manifest()),
    acceptPeer: async () => {
      if (approvals++ > 0) {
        ready();
        await release;
      }
      return true;
    },
  });
  const api = client();
  await api.call(host.id, 'POST', '/hello', {});
  const again = api.call(host.id, 'POST', '/hello', {});
  const events = [{ id: 'report-1', type: 'report.abuse', at: new Date().toISOString() }];
  try {
    await waiting;
    await api.call(host.id, 'POST', '/feedback', { events });
  } finally {
    resume();
    await again;
  }
  await api.call(host.id, 'POST', '/feedback', { events });
  assert.equal((await host.store.getPeer(origin))?.stats.reports, 1);
});
