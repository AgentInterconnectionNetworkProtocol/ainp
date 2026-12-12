/**
 * Pairwise-pseudonymous handles (spec §6.1).
 *
 * Each peer receives a distinct handle for the same member. Public profile fields can
 * still identify that member, so the host must minimise the card it shares.
 *
 *   handle = "h_" + base64url(HMAC-SHA256(nodeSecret, "ainp-handle|" + peerNodeId + "|" + memberId))[0:22]
 *            + "@" + authority(hostNodeId)
 */
import { createHmac } from 'node:crypto';

export function nodeAuthority(nodeId: string): string {
  return new URL(nodeId).host;
}

export function deriveHandle(secret: string | Buffer, hostNode: string, peerNode: string, memberId: string): string {
  const mac = createHmac('sha256', secret).update(`ainp-handle|${peerNode}|${memberId}`).digest('base64url');
  return `h_${mac.slice(0, 22)}@${nodeAuthority(hostNode)}`;
}

/** The authority part of a handle tells which node hosts the member. */
export function handleAuthority(handle: string): string {
  const at = handle.lastIndexOf('@');
  return at < 0 ? '' : handle.slice(at + 1);
}
