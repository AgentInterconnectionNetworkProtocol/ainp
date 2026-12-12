/**
 * AINP protocol constants (spec §4, §5, §14).
 * Everything here is normative for v0.1 — change only together with the spec.
 */

export const AINP_VERSION = '0.1';

/** Path of the node manifest, relative to the node origin (spec §5.2). */
export const MANIFEST_PATH = '/.well-known/ainp.json';

/** Profiles defined by v0.1. `core` is mandatory; the rest are optional (spec §4). */
export const PROFILES = ['core', 'intent', 'channel', 'directory', 'feedback'] as const;
export type ProfileName = (typeof PROFILES)[number];

/** Registered intent types (spec §14.1). Platforms MAY use `x-<name>` for private extensions. */
export const INTENT_TYPES = [
  'collaboration', // 找合作 / partner
  'resource', // 找资源 / 对接 / introductions
  'service', // 找产品或服务 / looking for a product or service provider
  'talent', // 找人做事：兼职、外包、招聘 / gig, freelance, hiring
  'financing', // 融资 / looking for investors
  'investment', // 投资 / looking for deals to invest in
  'question', // 求解答 / Q&A
  'chat', // 找人聊聊 / casual conversation, inspiration
  'event', // 找活动嘉宾 / 组局 / speakers, meetups
  'other',
] as const;
export type RegisteredIntentType = (typeof INTENT_TYPES)[number];

/** Registered error codes (spec §5.5, §14.2). */
export const ERROR_CODES = {
  bad_request: 400,
  unauthenticated: 401,
  peer_not_allowed: 403,
  content_rejected: 403,
  not_found: 404,
  handle_unknown: 404,
  conflict: 409,
  channel_not_open: 409,
  member_unavailable: 410,
  unsupported_version: 426,
  unsupported_profile: 501,
  rate_limited: 429,
  quota_exceeded: 429,
  internal: 500,
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

/** Signature header names (spec §5.3). */
export const HEADERS = {
  node: 'ainp-node',
  key: 'ainp-key',
  timestamp: 'ainp-timestamp',
  nonce: 'ainp-nonce',
  signature: 'ainp-signature',
  version: 'ainp-version',
} as const;

/** Maximum clock skew accepted on signed requests, in seconds (spec §5.3). */
export const MAX_CLOCK_SKEW_SECONDS = 300;

/** Message text limit in characters (spec §8.4). */
export const MAX_MESSAGE_CHARS = 4000;

/** Hard upper bound of candidates a host returns for one intent (spec §7.2). */
export const MAX_CANDIDATES = 50;
