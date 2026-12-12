import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateNodeKey, exportPublicKey, importPublicKey } from '../src/crypto/keys.ts';
import { NonceCache, signRequest, signingString, timestampFresh, verifySignature } from '../src/crypto/signing.ts';
import { deriveHandle, handleAuthority } from '../src/crypto/handles.ts';
import { scrubContacts } from '../src/privacy/scrub.ts';
import { tokenize } from '../src/match/keyword.ts';

test('signatures verify and bind every field', () => {
  const key = generateNodeKey('k1');
  const base = {
    method: 'POST',
    pathAndQuery: '/ainp/v1/intents',
    receiver: 'https://b.example',
    sender: 'https://a.example',
    body: '{"x":1}',
  };
  const h = signRequest(base, key);
  const input = { ...base, timestamp: Number(h['ainp-timestamp']), nonce: h['ainp-nonce']! };
  const pub = importPublicKey(exportPublicKey(key.publicKey));
  assert.equal(verifySignature(input, h['ainp-signature']!, pub), true);

  for (const tamper of [
    { body: '{"x":2}' },
    { receiver: 'https://c.example' },
    { pathAndQuery: '/ainp/v1/channels' },
    { method: 'PATCH' },
    { nonce: 'other' },
  ]) {
    assert.equal(verifySignature({ ...input, ...tamper }, h['ainp-signature']!, pub), false, JSON.stringify(tamper));
  }
  assert.equal(verifySignature(input, h['ainp-signature']!, generateNodeKey().publicKey), false);
});

test('signing string is stable (spec §5.3 test vector shape)', () => {
  const s = signingString({
    method: 'post',
    pathAndQuery: '/ainp/v1/intents',
    receiver: 'https://b.example',
    sender: 'https://a.example',
    timestamp: 1765000000,
    nonce: '3q2-7wAAAAAAAAAAAAAAAA',
    body: '',
  });
  assert.equal(
    s,
    ['AINP/0.1', 'POST', '/ainp/v1/intents', 'https://b.example', 'https://a.example', '1765000000', '3q2-7wAAAAAAAAAAAAAAAA', '47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU'].join('\n'),
  );
});

test('timestamps and nonces prevent replay', () => {
  const now = 1_765_000_000;
  assert.equal(timestampFresh(now - 299, now), true);
  assert.equal(timestampFresh(now - 301, now), false);
  const cache = new NonceCache();
  assert.equal(cache.check('https://a.example', 'n1', now), true);
  assert.equal(cache.check('https://a.example', 'n1', now), false);
  assert.equal(cache.check('https://b.example', 'n1', now), true);
});

test('handles are stable, pairwise and carry the host authority', () => {
  const h1 = deriveHandle('s', 'https://host.example', 'https://peer-a.example', 'u1');
  const h2 = deriveHandle('s', 'https://host.example', 'https://peer-a.example', 'u1');
  const h3 = deriveHandle('s', 'https://host.example', 'https://peer-b.example', 'u1');
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.match(h1, /^h_[A-Za-z0-9_-]{22}@host\.example$/);
  assert.equal(handleAuthority(h1), 'host.example');
});

test('scrubbing removes strong contact shapes but keeps ordinary numbers', () => {
  assert.equal(scrubContacts('加我 138 1234 5678 或 +8613912345678'), '加我 [phone hidden] 或 [phone hidden]');
  assert.equal(scrubContacts('mail me: a.b@example.com'), 'mail me: [email hidden]');
  assert.equal(scrubContacts('call +1 415 555 0100'), 'call [phone hidden]');
  assert.equal(scrubContacts('订单号 202612091234567890 销售额 15 20 30'), '订单号 202612091234567890 销售额 15 20 30');
  assert.equal(scrubContacts('身份证 110101199003071234'), '身份证 [id hidden]');
});

test('tokenizer handles Chinese bigrams and English words', () => {
  const t = tokenize('找 React 小程序开发');
  assert.ok(t.has('react'));
  assert.ok(t.has('小程'));
  assert.ok(t.has('程序'));
});

test('the published hello fixture verifies byte-for-byte including non-ASCII JSON', async () => {
  const { readFileSync } = await import('node:fs');
  const { bodyDigest } = await import('../src/crypto/signing.ts');
  const vector = JSON.parse(readFileSync(new URL('../../../spec/vectors/hello.json', import.meta.url), 'utf8'));
  assert.equal(bodyDigest(vector.input.body), vector.bodyDigest);
  assert.equal(signingString(vector.input), vector.signingString);
  const publicKey = importPublicKey(vector.publicKey);
  assert.equal(verifySignature(vector.input, vector.signature, publicKey), true);
  assert.equal(verifySignature({ ...vector.input, body: vector.input.body + '\n' }, vector.signature, publicKey), false);
});
