/**
 * A tiny, dependency-free matcher that works for Chinese and English text.
 *
 * It mirrors one product lesson from 独行录: **canOffer ("what I can provide") is the axis of
 * matching** — an intent is a demand, so the best candidates are the members whose supply
 * overlaps it. Real platforms will plug in embeddings, learned rankers or LLM judges instead;
 * AINP does not care how matching is done, only what crosses the wire.
 */
import type { Intent } from '../protocol/types.ts';
import type { LocalCard, MatchResult } from '../node/adapter.ts';

const STOP = new Set(['the', 'and', 'for', 'with', 'who', 'can', 'are', 'you', 'our', 'need', 'looking', '一个', '我们', '需要', '寻找', '找到', '可以', '能够', '有没有']);

/** Latin words (≥2 chars) + CJK character bigrams. */
export function tokenize(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const w of lower.match(/[a-z0-9][a-z0-9+#.-]*/g) ?? []) if (w.length >= 2 && !STOP.has(w)) out.add(w);
  for (const run of lower.match(/[\u3400-\u9fff]+/g) ?? []) {
    if (run.length === 1) continue;
    for (let i = 0; i < run.length - 1; i++) {
      const bg = run.slice(i, i + 2);
      if (!STOP.has(bg)) out.add(bg);
    }
  }
  return out;
}

function overlap(a: Set<string>, b: Set<string>): string[] {
  const hits: string[] = [];
  for (const t of a) if (b.has(t)) hits.push(t);
  return hits;
}

/** Turn matched tokens back into readable phrases of the member text ("小程","程序" → "小程序"). */
export function phrases(text: string, hits: string[]): string[] {
  const hit = new Set(hits);
  const out: string[] = [];
  const lower = text.toLowerCase();
  for (const w of lower.match(/[a-z0-9][a-z0-9+#.-]*/g) ?? []) if (hit.has(w) && !out.includes(w)) out.push(w);
  for (const run of lower.match(/[\u3400-\u9fff]+/g) ?? []) {
    let i = 0;
    while (i < run.length - 1) {
      if (!hit.has(run.slice(i, i + 2))) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < run.length - 1 && hit.has(run.slice(j + 1, j + 3))) j++;
      const p = run.slice(i, j + 2);
      if (!out.includes(p)) out.push(p);
      i = j + 1;
    }
  }
  return out;
}

const ROLE_HINTS: Record<string, string[]> = {
  financing: ['investor'],
  investment: ['founder', 'opc'],
  talent: ['developer', 'designer', 'freelancer'],
  service: ['developer', 'designer', 'agency'],
  event: ['community', 'speaker'],
};

export function keywordMatch(
  intent: Intent,
  members: { id: string; card: LocalCard; discoverable?: boolean }[],
  limit: number,
): MatchResult[] {
  const q = tokenize([intent.title, intent.detail ?? '', ...(intent.tags ?? [])].join(' '));
  if (q.size === 0) return [];
  const wantRoles = ROLE_HINTS[intent.type] ?? [];
  const results: MatchResult[] = [];

  for (const m of members) {
    if (m.discoverable === false) continue;
    const c = m.card;
    const offerHits = overlap(q, tokenize(c.canOffer ?? ''));
    const tagHits = overlap(q, tokenize((c.tags ?? []).join(' ')));
    const profileHits = overlap(q, tokenize([c.headline ?? '', c.bio ?? ''].join(' ')));
    const roleHit = wantRoles.some((r) => c.roles?.includes(r));

    const raw = offerHits.length * 3 + tagHits.length * 2 + profileHits.length + (roleHit ? 2 : 0);
    if (raw === 0) continue;
    const score = 1 - Math.exp(-raw / 10);

    const reasons: string[] = [];
    if (offerHits.length) reasons.push(`canOffer: ${phrases(c.canOffer ?? '', offerHits).slice(0, 4).join(' / ')}`);
    if (tagHits.length) reasons.push(`tags: ${phrases((c.tags ?? []).join(' '), tagHits).slice(0, 4).join(' / ')}`);
    if (roleHit) reasons.push(`role fits ${intent.type}`);
    results.push({ memberId: m.id, score, reasons });
  }
  return results.sort((a, b) => b.score - a.score).slice(0, limit);
}
