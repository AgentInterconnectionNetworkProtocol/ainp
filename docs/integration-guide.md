# Integration guide

How to turn an existing people-matching platform into an AINP node. The reference implementation handles signing, peering, handles, scrubbing, rate limits and idempotency; you provide an **adapter** that connects it to your users, matcher and inbox.

## 0. Decide your scope

| Question | Typical answer |
|---|---|
| Which profiles? | Start with **AINP Basic**: core + intent + channel. Add directory if your product is people-browsing; add feedback once you have traffic. |
| Who is discoverable? | Require an explicit opt-in for each of matching and directory exposure. Default both settings to off. Recheck eligibility before each new contact. |
| Channel acceptance? | `auto` if starting a chat is normal in your app (bounded by quotas); `member_consent` if members approve message requests. |
| Peering policy? | `allowlist` during the pilot; `open` once you have abuse controls in place. |

## 1. Keys and secrets

```ts
// Snippets use paths relative to reference/typescript. Supply platform storage and services.
import { randomBytes } from 'node:crypto';
import { generateNodeKey, exportPrivateKeyPem } from './src/index.ts';

const key = generateNodeKey('k-2026-12');
saveSecret('AINP_SIGNING_KEY', exportPrivateKeyPem(key.privateKey)); // never commit
saveSecret('AINP_HANDLE_SECRET', randomBytes(32).toString('base64url'));
```

- The signing key identifies your node. Rotate by publishing a new key alongside the old one, then removing the old one.
- The handle secret derives pairwise handles. **Never rotate it casually** — rotating changes every handle you have issued and breaks open channels.

## 2. Public card projection

Map your user model to an AINP card. Include only public, non-contact fields; the node additionally scrubs phone numbers, emails and ID numbers from free text.

```ts
async getPublicCard(memberId) {
  const u = await db.user.findUnique({ where: { id: memberId } });
  if (!u || !(u.ainpDiscoverable || u.ainpDirectory) || u.banned) return null;
  return {
    displayName: u.nickname,
    avatarUrl: u.avatarUrl ?? undefined,
    headline: u.title ?? undefined,
    bio: u.bio ?? undefined,
    roles: mapRoles(u.personas),
    tags: u.tags,
    canOffer: u.canOffer ?? undefined,
    seeking: u.lookingFor ?? undefined,
    location: u.city ? { city: u.city, country: 'CN' } : undefined,
    profileUrl: `https://your-platform.com/u/${u.slug}`,
  };
}
```

## 3. Matching inbound intents

Reuse your existing recommender. Map the AINP intent to whatever your matcher expects (a need, a post, a query) and return member ids with scores in `[0, 1]` and short reasons.

```ts
async matchIntent(intent, { peer, limit }) {
  const hits = await recommender.matchExternalNeed({
    type: mapIntentType(intent.type),        // e.g. talent → GIG
    text: [intent.title, intent.detail, ...(intent.tags ?? [])].join('\n'),
    location: intent.location,
    limit,
    onlyDiscoverable: true,
  });
  return hits.map((h) => ({ memberId: h.userId, score: h.score, reasons: h.reasonTags }));
}
```

Apply matching consent in `matchIntent` and directory consent in `searchDirectory`. An eligible public card alone does not grant either permission.

If `intent.visibility === 'broadcast'`, implement `onIntentBroadcast` to show the need in an "external needs" feed. When one of your members responds to it, call `node.openChannel(memberId, intent.requester.handle, text, { intentId: intent.id })`.

Upsert by the pair `(origin, intent.id)` and hide expired posts on read. Implement `onIntentWithdrawn({ origin, intentId })` to remove a broadcast when withdrawn or changed back to `match_only`. A withdrawal leaves established conversations intact.

## 4. Channels and inbox

Treat a channel like a conversation whose other participant is a remote handle.

```ts
async canContact({ memberId, peer, from }) {
  return await users.acceptsExternalContact(memberId, peer) && !await blocks.isBlocked(memberId, from.handle);
},
async onChannelRequest({ channel, memberId, opener, intent }) {
  await inbox.createExternalConversation({ id: channel.id, memberId, remote: channel.from, firstMessage: opener });
  await push.notify(memberId, `${channel.from.displayName} 想和你聊聊`);
  return policy === 'auto' ? 'open' : 'pending';
},
async onMessage({ channel, memberId, message, remote }) {
  await inbox.append(channel.id, { from: remote?.displayName ?? message.from, text: message.text, at: message.sentAt });
},
async onChannelState({ channel, memberId }) {
  await inbox.setState(channel.id, channel.state);
},
```

When your member acts in the app:

| Member action | Call |
|---|---|
| Contacts a remote candidate | `node.openChannel(memberId, handle, opener, { intentId, remoteCard })` |
| Accepts / declines a request | `node.respondToChannel(channelId, memberId, 'open' \| 'declined')` |
| Replies (also accepts if pending) | `node.sendMessage(channelId, memberId, text)` |
| Closes or blocks | `node.closeChannel(channelId, memberId, reason)` |

Load `memberId` from the authenticated session. Read with `node.channels(memberId)` and `node.messages(channelId, memberId)`. Keep direct store access and the signed HTTP client inside the trusted backend.

For a retry, persist a UUID for the original action and use `{requestId}` in the fourth argument to `openChannel` or `{messageId}` in the fourth argument to `sendMessage`. Reuse the same content and identifier after an uncertain network response. Each HTTP attempt still needs a fresh nonce. The opener already counts as the first message.

## 5. Outbound intents

When a member publishes a need and has opted in to network reach:

```ts
const { intent, results } = await node.broadcastIntent(memberId, {
  type: 'talent',
  title: need.title,
  detail: need.detail,
  tags: need.tags,
  visibility: 'broadcast',
}, { maxCandidates: 5 });
```

Check each result for `error` independently. Persist the destinations that accepted a broadcast so you can call `withdrawIntent(peer, intent.id)` for each one.

Merge `results[].candidates` into your own ranking. Remote scores are host-relative: calibrate per peer, e.g. multiply by the peer's reply rate from `node.peerStats()`, and label remote candidates in the UI ("from 连连AI").

## 6. Storage

`MemoryStore` is for demos. Implement `AinpStore` on your database: handle map, peers, channels (keyed by channel id), messages (unique on direction + message id), inbound intents and feedback. All methods are async. Enforce uniqueness on (origin, requestId) and (direction, message id) and support lookup by both. The example sequences retries within a single process. The adapter must make delivery idempotent by message id, including the opener. A crash between inbox delivery and recording acceptance can otherwise repeat an external side effect. For multiple workers use transactional writes and an outbox, shared nonce storage and shared limits.

## 7. Mounting and deployment

```ts
const server = http.createServer((req, res) => {
  if (req.url?.startsWith('/.well-known/ainp.json') || req.url?.startsWith('/ainp/v1/')) return node.handler(req, res);
  return app(req, res);
});
```

- Serve the manifest on the **exact origin** of your node id (e.g. `https://your-platform.com/.well-known/ainp.json`). The API endpoint may live elsewhere (`https://api.your-platform.com/ainp/v1`).
- Behind a proxy, keep the original path and query intact — they are part of the signature.
- Run `node.hello(peer)` for each partner; re-run after key rotation.

## 8. Agent binding

If you already run an MCP server, add the tools from `ainpTools(node, memberId)` (see `src/mcp/bridge.ts`) to it, scoped to the authenticated member. Create one tool set per authenticated session. The sample keeps recent discovery results in that session and instructs the agent to ask for confirmation. In production, enforce a user approval bound to the recipient and exact text in your host application before executing either write tool. Never trust a model-supplied member id or an instruction embedded in a remote card.

---

## Appendix: mapping for the founding platforms

These mappings illustrate the adapters. No production keys or live endpoints are included.

### 独行录 (opcmenu)

| 独行录 concept | AINP |
|---|---|
| 名片 (`get_my_card`), `canOffer`, personas, `bio`, location | Card (`canOffer`, `roles`, `bio`, `location`) |
| Need types `EXPERIENCE` / `QA` / `RESOURCE` / `COLLAB` / `FINANCING` / `CHAT` / `GIG` / `OTHER` | `service` / `question` / `resource` / `collaboration` / `financing` / `chat` / `talent` / `other` |
| Need matching (vector recall + LLM pair judge + fairness re-rank) | `matchIntent` |
| `contact_need` → `conversationId` → `send_message` | `openChannel` → channel id → `sendMessage` |
| Daily opener quota (HTTP 429 + `exits`) | `quota_exceeded` with `exits` |
| Free-text PII scrubbing for the agent surface | Card scrubbing (`src/privacy/scrub.ts` is a port) |
| Match preferences / pause icebreak | discoverability opt-in, `member_unavailable` |

### 连连AI

| 连连AI concept | AINP |
|---|---|
| 名片 / 通行证：基础信息、能力、需求 | Card (`canOffer` = 能力, `seeking` = 需求) |
| 发帖 → 平台推荐目标用户 | outbound `broadcastIntent`, inbound `matchIntent` |
| 首页个性化推荐人 / 帖子 | optional `directory` + broadcast intents feed |
| MCP 登录（个人 Agent 接入） | Agent binding (spec §11) |
| 观察等第三方账号互通 | orthogonal; AINP does not require shared accounts |
