/**
 * Ed25519 key helpers built on node:crypto (no dependencies).
 * Public keys travel as raw 32 bytes, base64url without padding (spec §5.2).
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';

export interface NodeKeyPair {
  id: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
}

export function generateNodeKey(id = `k-${new Date().toISOString().slice(0, 10)}`): NodeKeyPair {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { id, privateKey, publicKey };
}

/** Raw 32-byte Ed25519 public key → base64url. */
export function exportPublicKey(key: KeyObject): string {
  const jwk = key.export({ format: 'jwk' }) as { x?: string };
  if (!jwk.x) throw new Error('not an Ed25519 public key');
  return jwk.x;
}

export function importPublicKey(raw: string): KeyObject {
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw }, format: 'jwk' });
}

/** PKCS#8 PEM for persisting a node key (keep it secret, never commit it). */
export function exportPrivateKeyPem(key: KeyObject): string {
  return key.export({ format: 'pem', type: 'pkcs8' }).toString();
}

export function importPrivateKeyPem(id: string, pem: string): NodeKeyPair {
  const privateKey = createPrivateKey(pem);
  return { id, privateKey, publicKey: createPublicKey(privateKey) };
}
