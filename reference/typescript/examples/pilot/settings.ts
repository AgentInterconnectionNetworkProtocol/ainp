/** Shared operator settings for test nodes. No network or platform defaults are read on import. */
import { readFile } from 'node:fs/promises';
import { importPrivateKeyPem, normalizeNodeId } from '../../src/index.ts';
import { normalizeEndpoint } from '../../src/transport/client.ts';
import { PilotError } from './common.ts';

export function entries(value?: string) {
  return (value ?? '').split(/[,\s]+/).filter(Boolean);
}

export function testUrls(env: NodeJS.ProcessEnv) {
  const blocked = new Set(entries(env.AINP_BLOCKED_HOSTS).map((name) => {
    if (/[/@?#:\s\\]/.test(name)) throw new PilotError('invalid_blocked_host');
    return new URL('https://' + name).hostname.replace(/\.$/, '');
  }));
  return (raw: string | undefined, endpoint = false) => {
    if (!raw) throw new PilotError('missing_test_url');
    const url = endpoint ? normalizeEndpoint(raw) : normalizeNodeId(raw);
    if (blocked.has(new URL(url).hostname.replace(/\.$/, ''))) throw new PilotError('blocked_test_host');
    return url;
  };
}

export function portNumber(env: NodeJS.ProcessEnv, fallback = 7102) {
  const raw = env.AINP_PORT;
  if (raw === undefined) return fallback;
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(port) || port < 1 || port > 65535) throw new PilotError('invalid_port');
  return port;
}

export async function identity(env: NodeJS.ProcessEnv) {
  const url = testUrls(env);
  const self = url(env.AINP_NODE_URL);
  const endpoint = url(env.AINP_ENDPOINT ?? self + '/ainp/v1', true);
  const port = portNumber(env);
  const handleSecret = env.AINP_HANDLE_SECRET;
  if (!handleSecret || handleSecret.trim().length < 32) throw new PilotError('missing_handle_secret');
  if (!env.AINP_KEY_FILE) throw new PilotError('missing_signing_key');
  try {
    const key = importPrivateKeyPem(env.AINP_KEY_ID ?? 'pilot-1', await readFile(env.AINP_KEY_FILE, 'utf8'));
    if (key.privateKey.asymmetricKeyType !== 'ed25519' || !/^[\x21-\x7e]{1,64}$/.test(key.id)) throw new Error();
    return { self, endpoint, port, key, handleSecret };
  } catch {
    throw new PilotError('invalid_signing_key');
  }
}
