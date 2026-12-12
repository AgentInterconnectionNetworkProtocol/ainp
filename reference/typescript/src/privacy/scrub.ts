/**
 * Contact-detail scrubbing for shared cards, intents and match reasons (spec §12.2).
 * Message text is intentionally outside this projection.
 *
 * Ported from the 独行录 (opcmenu) MCP server's single source of truth for free-text PII
 * redaction. The regexes are intentionally narrow: they only match strong shapes (mainland
 * China mobile numbers, emails, PRC resident ID numbers). Guessing WeChat IDs would mangle
 * normal text ("my product is called wechat_helper"), so we do not.
 *
 * Nodes MAY apply stricter rules; they MUST NOT ship raw phone numbers or emails in cards.
 */
import type { LocalCard } from '../node/adapter.ts';
import type { Intent, Location } from '../protocol/types.ts';

/** Mainland mobile: separators only at 3-4-4 positions; +86 / 0086 / 86 prefixes are consumed. */
const CN_MOBILE = /(?<!\d)(?:\+?0{0,2}86[ -]?|0)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)/g;
/** International E.164-ish numbers with an explicit plus sign. */
const INTL_PHONE = /(?<![\w+])\+(?:[1-9]\d{0,2})[ -]?(?:\d[ -]?){6,13}\d(?!\d)/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** PRC resident ID: real structure, not "any 18 digits" (order numbers must survive). */
const ID_CARD = /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g;

export function scrubContacts(text: string): string {
  return text
    .replace(EMAIL_RE, '[email hidden]')
    .replace(ID_CARD, '[id hidden]')
    .replace(CN_MOBILE, '[phone hidden]')
    .replace(INTL_PHONE, '[phone hidden]');
}

export function scrubOptional<T extends string | undefined>(v: T): T {
  return (v === undefined ? v : scrubContacts(v)) as T;
}

function bounded(text: string, limit: number): string {
  return Array.from(scrubContacts(text)).slice(0, limit).join('');
}

function publicLocation(location: Location): Location {
  const out: Location = {};
  if (location.city) out.city = bounded(location.city, 80);
  if (location.region) out.region = bounded(location.region, 80);
  if (location.country && /^[A-Z]{2}$/.test(location.country)) out.country = location.country;
  if (typeof location.remote === 'boolean') out.remote = location.remote;
  return out;
}

// Drop URLs containing contact details instead of producing a broken link by redacting it.
function publicLink(value: string): boolean {
  try {
    const url = new URL(value);
    const decoded = decodeURIComponent(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && scrubContacts(decoded) === decoded;
  } catch {
    return false;
  }
}

/** Project nested objects too. Platform records can contain additional private fields at runtime. */
export function scrubLocalCard(card: LocalCard): LocalCard {
  const out: LocalCard = { displayName: bounded(card.displayName, 80) };
  if (card.avatarUrl?.startsWith('https://') && publicLink(card.avatarUrl)) out.avatarUrl = card.avatarUrl;
  if (card.profileUrl && publicLink(card.profileUrl)) out.profileUrl = card.profileUrl;
  if (card.headline) out.headline = bounded(card.headline, 200);
  if (card.bio) out.bio = bounded(card.bio, 2000);
  if (card.canOffer) out.canOffer = bounded(card.canOffer, 2000);
  if (card.seeking) out.seeking = bounded(card.seeking, 2000);
  if (card.roles?.length) out.roles = card.roles.slice(0, 32).map((role) => bounded(role, 64));
  if (card.tags?.length) out.tags = card.tags.slice(0, 32).map((tag) => bounded(tag, 64));
  if (card.location) out.location = publicLocation(card.location);
  if (card.languages?.length) out.languages = card.languages.map(scrubContacts);
  if (card.verified) {
    const { phone, identity, organization } = card.verified;
    out.verified = {};
    if (typeof phone === 'boolean') out.verified.phone = phone;
    if (typeof identity === 'boolean') out.verified.identity = identity;
    if (organization) out.verified.organization = scrubContacts(organization);
  }
  if (card.updatedAt && Number.isFinite(Date.parse(card.updatedAt))) out.updatedAt = card.updatedAt;
  return out;
}

/** Extension values are JSON. Preserve unknown fields, excluding keys containing contact details. */
function scrubExtension(value: unknown): unknown {
  if (typeof value === 'string') return scrubContacts(value);
  if (Array.isArray(value)) return value.map(scrubExtension);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => scrubContacts(key) === key)
      .map(([key, child]) => [key, scrubExtension(child)]));
  }
  return value;
}

type IntentFields = Pick<Intent, 'title' | 'detail' | 'tags' | 'locale' | 'location' | 'extensions'>;

/** Return a new draft. Never edit the member's original post or the local card. */
export function scrubIntentFields<T extends IntentFields>(draft: T): T {
  return {
    ...draft,
    title: scrubContacts(draft.title),
    ...(draft.detail ? { detail: scrubContacts(draft.detail) } : {}),
    ...(draft.tags ? { tags: draft.tags.map(scrubContacts) } : {}),
    ...(draft.locale ? { locale: scrubContacts(draft.locale) } : {}),
    ...(draft.location ? { location: publicLocation(draft.location) } : {}),
    ...(draft.extensions ? { extensions: scrubExtension(draft.extensions) } : {}),
  };
}
