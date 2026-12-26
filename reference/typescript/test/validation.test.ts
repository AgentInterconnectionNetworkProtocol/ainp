import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DemoPlatform } from '../examples/demo-platform.ts';
import { exportPublicKey, generateNodeKey } from '../src/crypto/keys.ts';
import { readSignatureHeaders, signRequest, verifySignature } from '../src/crypto/signing.ts';
import { AinpNode } from '../src/node/node.ts';
import { HEADERS } from '../src/protocol/constants.ts';
import { AinpError } from '../src/protocol/errors.ts';
import type { Manifest } from '../src/protocol/types.ts';
import {
  assertCard, assertFeedback, assertHello, assertMessage, assertOpenChannel, assertSubmitIntent,
  assertUpdateChannel, parseDirectoryQuery,
} from '../src/protocol/validate.ts';
import { AinpClient, normalizeEndpoint, normalizeNodeId } from '../src/transport/client.ts';

const self = 'https://origin.example';
const peer = 'https://host.example';
const key = generateNodeKey();
const at = new Date().toISOString();
const card = { handle: 'h_ABCDEFGH@origin.example', displayName: 'Ada' };
const intent = {
  id: 'in_1', type: 'service', title: 'Need a developer', requester: card, visibility: 'match_only',
  createdAt: at, expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
};
const manifest: Manifest = {
  ainp: '0.1', name: 'Host', node: peer, endpoint: 'https://api.host.example/v1',
  profiles: { core: '0.1', intent: '0.1', channel: '0.1' },
  keys: [{ id: key.id, alg: 'Ed25519', publicKey: exportPublicKey(key.publicKey) }],
  policy: { channelAcceptance: 'member_consent', peering: 'open', maxCandidatesPerIntent: 10 },
  updatedAt: at,
};

function errorCode(code: string) {
  return (e: unknown) => e instanceof AinpError && e.code === code;
}
const badRequest = errorCode('bad_request');

test('node ids are origins, and HTTP is restricted to explicit local development', () => {
  assert.equal(normalizeNodeId('https://Host.example:443/'), peer);
  for (const bad of [peer + '/sub', peer + '?x', peer + '#', 'https://user@host.example', 'http://host.example']) {
    assert.throws(() => normalizeNodeId(bad, true), badRequest);
  }
  for (const loopback of ['localhost', '127.0.0.1', '[::1]']) {
    const local = `http://${loopback}:7701`;
    assert.throws(() => normalizeNodeId(local), badRequest);
    assert.throws(() => normalizeEndpoint(local), badRequest);
    assert.equal(normalizeEndpoint(local + '/v1/', true), local + '/v1');
  }
});

test('discovery validates the complete manifest before trusting or caching an endpoint', async () => {
  for (const change of [
    { node: self }, { keys: [] }, { keys: [null] }, { keys: [...manifest.keys, ...manifest.keys] },
    { keys: [{ ...manifest.keys[0], publicKey: 'invalid' }] }, { keys: [{ ...manifest.keys[0], notAfter: '2027' }] },
    { policy: null }, { profiles: { core: 1 } }, { profiles: {} }, { ainp: '1.0' },
    { endpoint: 'http://host.example/api' }, { endpoint: 'http://localhost/api' }, { endpoint: peer + '/v1?x' },
    { endpoint: 'https://name@host.example/api' }, { endpoint: peer + '/v1#fragment' },
  ]) {
    let calls = 0;
    const client = new AinpClient({
      self, key, allowInsecureLocalhost: true,
      fetch: async () => Response.json(calls++ ? manifest : { ...manifest, ...change }),
    });
    await assert.rejects(client.getManifest(peer), AinpError);
    assert.equal((await client.getManifest(peer)).endpoint, manifest.endpoint);
    assert.equal(calls, 2);
  }
});

test('discovery and signed calls disable redirects, validate replies and isolate cached keys and endpoints', async () => {
  const seen: string[] = [];
  const client = new AinpClient({
    self, key,
    fetch: async (url, options) => {
      assert.equal(options?.redirect, 'error');
      seen.push(String(url));
      if (seen.length === 1) return Response.json(manifest);
      if (seen.length === 2) return Response.json({ status: 'accepted', node: peer, profiles: manifest.profiles });
      return Response.json({ cards: [card] }); // This card belongs to the origin, not the peer.
    },
  });
  const copy = await client.getManifest(peer);
  copy.endpoint = self;
  copy.keys.length = 0;
  assert.equal((await client.getManifest(peer)).keys.length, 1);
  await client.call(peer, 'POST', '/hello', {});
  await assert.rejects(client.call(peer, 'GET', '/directory/cards'), badRequest);
  assert.deepEqual(seen, [peer + '/.well-known/ainp.json', manifest.endpoint + '/hello', manifest.endpoint + '/directory/cards']);
});

test('signed requests bind the actual version and require canonical header encodings', () => {
  const input = { sender: self, receiver: peer, method: 'POST', pathAndQuery: '/v1/hello', body: '{}', version: '0.2' };
  const headers = signRequest(input, key);
  const parsed = readSignatureHeaders(headers);
  assert.equal(verifySignature({ ...input, ...parsed }, parsed.signature, key.publicKey), true);
  assert.equal(verifySignature({ ...input, ...parsed, version: '0.1' }, parsed.signature, key.publicKey), false);
  for (const name of Object.values(HEADERS)) {
    assert.throws(() => readSignatureHeaders({ ...headers, [name]: undefined }), errorCode('unauthenticated'));
  }
  for (const patch of [
    { [HEADERS.node]: self + '/path' }, { [HEADERS.version]: '0' },
    { [HEADERS.version]: '0.1.0' }, { [HEADERS.version]: '0.abc' },
    { [HEADERS.timestamp]: parsed.timestamp + '.1' }, { [HEADERS.timestamp]: '0' + parsed.timestamp },
    { [HEADERS.nonce]: 'dGVzdA' }, { [HEADERS.nonce]: parsed.nonce + '==' },
    { [HEADERS.signature]: 'invalid' }, { [HEADERS.signature]: parsed.signature + '=' },
  ]) {
    assert.throws(() => readSignatureHeaders({ ...headers, ...patch }), errorCode('unauthenticated'));
  }
  assert.throws(() => readSignatureHeaders({ ...headers, [HEADERS.version]: '1.0' }), errorCode('unsupported_version'));
});

test('wire payloads enforce UTC, known field types and code point limits without rejecting future fields', () => {
  assertCard({ ...card, displayName: '🧩'.repeat(80), future: 1 });
  assertHello({}, self);
  assertSubmitIntent({ intent: { ...intent, type: 'x-demo' }, maxCandidates: 50 });
  for (const field of [
    { displayName: '🧩'.repeat(81) }, { languages: [null] }, { tags: Array(33).fill('tag') },
    { location: { country: 'China' } }, { verified: { phone: 'yes' } }, { headline: null },
    { avatarUrl: 'http://host.example/avatar' }, { profileUrl: 'invalid' }, { updatedAt: '2026-02-30T00:00:00Z' },
  ]) assert.throws(() => assertCard({ ...card, ...field }), badRequest);
  for (const field of [
    { type: 'unregistered' }, { extensions: [] }, { detail: false }, { location: { remote: 1 } },
    { createdAt: '2026-01-01' }, { createdAt: '2026-01-01T12:00:00+08:00' }, { expiresAt: '2000-01-01T00:00:00Z' },
  ]) assert.throws(() => assertSubmitIntent({ intent: { ...intent, ...field } }), badRequest);
  const msg = { id: 'm1', from: card.handle, sentAt: at, text: '🧩'.repeat(4000), channelId: 'ch_1234567890123456' };
  assertMessage(msg);
  assert.throws(() => assertMessage({ ...msg, text: msg.text + 'a' }), badRequest);
  assert.throws(() => assertOpenChannel({ requestId: '1', from: card, to: 'h_ABCDEFGH@host.example', opener: { text: '  ' } }), badRequest);
  assert.throws(() => assertUpdateChannel({ state: 'open', reason: 'a'.repeat(501) }), badRequest);
  assert.throws(() => assertFeedback({ events: [{ type: 'report.spam', at, note: 'a'.repeat(501) }] }), badRequest);
  assert.deepEqual(parseDirectoryQuery(new URLSearchParams('roles=a&roles=b')), { roles: ['a', 'b'], limit: 20 });
  for (const q of ['limit=', 'limit=0', 'limit=51', 'limit=4.5', 'limit=1&limit=2']) {
    assert.throws(() => parseDirectoryQuery(new URLSearchParams(q)), badRequest);
  }
});

test('invalid signed input and replay fail before writes or platform notifications', async () => {
  const platform = new DemoPlatform('Host', []);
  const node = new AinpNode({
    node: 'http://127.0.0.1:7701', name: 'Host', handleSecret: 'test', adapter: platform,
    allowInsecureLocalhost: true,
    fetch: async () => Response.json({
      ...manifest, node: self, endpoint: self + '/v1', profiles: { ...manifest.profiles, feedback: '0.1' },
    }),
  });
  const server = await node.listen(7701);
  try {
    const client = new AinpClient({ self, key, allowInsecureLocalhost: true });
    for (const body of [null, [], { manifestUrl: 'invalid' }, { manifestUrl: peer }, { message: 'a'.repeat(501) }]) {
      await assert.rejects(client.call(node.id, 'POST', '/hello', body), badRequest);
    }
    for (const maxCandidates of [null, 0, 3.5, '4', 51]) {
      await assert.rejects(client.call(node.id, 'POST', '/intents', { intent, maxCandidates }), badRequest);
    }
    assert.deepEqual(await node.store.listInboundIntents(), []);
    for (const event of [null, { type: 'unknown', at }, { type: 'report.spam', at: 'today' }]) {
      await assert.rejects(client.call(node.id, 'POST', '/feedback', { events: [{ type: 'report.spam', at }, event] }), badRequest);
    }
    assert.equal(platform.feedback.length, 0);

    const body = JSON.stringify({ events: [{ type: 'channel.replied', at }] });
    const url = new URL(node.endpoint + '/feedback');
    const headers = signRequest({ sender: self, receiver: node.id, method: 'POST', pathAndQuery: url.pathname, body }, key);
    const send = async (patch: Record<string, string> = {}) => {
      const res = await fetch(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', ...patch }, body });
      await res.json();
      return res.status;
    };
    assert.equal(await send({ [HEADERS.version]: '1.0' }), 426);
    assert.equal(await send({ [HEADERS.version]: '0.2' }), 401);
    assert.equal(await send(), 202);
    assert.equal(await send(), 401);
    assert.equal(platform.feedback.length, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
