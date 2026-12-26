import { normalizeNodeId, type NodePolicy } from '../../src/index.ts';
import { PilotError } from '../pilot/common.ts';
import { approvedPeers, testUrls } from '../pilot/settings.ts';

export function localOrigin(raw: string): string {
  const id = normalizeNodeId(raw, true);
  const url = new URL(id);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) {
    throw new PilotError('loopback_only');
  }
  return id;
}

/** Admission is an operator decision, distinct from the per-member invitation policy. */
export async function admission(env: NodeJS.ProcessEnv, local: boolean) {
  const hasList = env.AINP_ALLOWLIST_FILE !== undefined || env.AINP_ALLOWLIST !== undefined;
  const policy = env.AINP_PEERING ?? (local && !hasList ? 'open' : 'allowlist');
  const acceptance = env.AINP_CHANNEL_ACCEPTANCE ?? 'member_consent';
  if (policy !== 'open' && policy !== 'allowlist') throw new PilotError('invalid_peering');
  if (acceptance !== 'member_consent' && acceptance !== 'auto') throw new PilotError('invalid_acceptance');
  if (policy === 'open' && hasList) throw new PilotError('open_with_allowlist');
  const origin = local ? localOrigin : testUrls(env);
  let approved = new Set<string>();
  async function reload() {
    // Parse the entire replacement before swapping. An invalid update leaves the last good list active.
    approved = await approvedPeers(env, origin) ?? new Set<string>();
    return approved.size;
  }
  await reload();
  return {
    policy: { peering: policy, channelAcceptance: acceptance } satisfies Partial<NodePolicy>,
    reload,
    permits(id: string): boolean {
      try {
        return origin(id) === id && (policy === 'open' || approved.has(id));
      } catch {
        return false;
      }
    },
  };
}
