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

- The signing key identifies your node. Publish verification-only keys in `additionalKeys`, each with a distinct `id`, `alg: 'Ed25519'` and `publicKey: exportPublicKey(pair.publicKey)`. Keep private material out of that list. Publish the new key alongside the current key before switching the signer. During the overlap, set `key` to the new pair and put the previous public key in `additionalKeys` with a UTC `notAfter`. Repeat `hello` after each change, then remove the retired key.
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

Upsert by `(origin, intent.id)` for the same requester and advance `createdAt` on an edit. Hide expired posts on read. Implement `onIntentWithdrawn({ origin, intentId })` to remove a broadcast when withdrawn or changed back to `match_only`. A withdrawal leaves established conversations intact. Use a fresh id to publish again after withdrawal.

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

The channel passed to `onChannelRequest` is provisional. After the channel and opener are stored, `onChannelState` receives `initial: true` with the effective state. Update the existing inbox item by channel id. Under `member_consent` an adapter request to open immediately stays pending. Further remote changes and terminal-state reconciliation also call `onChannelState`. Keep callbacks short and queue any outbound action separately.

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

Check each result for `error` independently. Persist every attempted destination. A timeout can mean the peer stored the intent and the receipt was lost. On withdrawal stop all queued submissions and call `withdrawIntent(peer, intent.id)` for each destination, including timeouts.

Merge `results[].candidates` into your own ranking. Remote scores are host-relative: calibrate per peer, e.g. multiply by the peer's reply rate from `node.peerStats()`, and label remote candidates in the UI ("from AgentMe (连连AI)").

## 6. Storage

`MemoryStore` is for demos. Implement `AinpStore` on your database and preserve the handle map, peer records (including `negotiatedProfiles`), channels and message history. For existing adapters, update these storage operations before switching versions.

- Enforce uniqueness and lookup on `(origin, requestId)` and `(direction, message id)`. Make inbox delivery idempotent by message id, including the opener.
- Serialize submission and withdrawal per `(origin, intent.id)`. Persist `markIntentWithdrawn(origin, id, untilMs)` even when no live copy exists. Retain the latest deadline across revisions and repeated withdrawals. If an edit shortens the expiry, keep a marker until earlier copies also expire. Check `isIntentWithdrawn` before matching and clean up expired markers. Store only the key and expiry for a marker.
- Make `addFeedback` insert unseen events atomically and return the inserted subset. Deduplicate by the keys in [§10.1](../spec/ainp-0.1.md#101-sending-feedback), including duplicates in one batch.
- The example coordinates one process. For multiple workers, commit state transitions and reliable notification jobs in a transaction. Avoid holding database locks during network calls. Share replay protection and rate limits across instances.

## 7. Mounting and deployment

```ts
const server = http.createServer((req, res) => {
  if (req.url?.startsWith('/.well-known/ainp.json') || req.url?.startsWith('/ainp/v1/')) return node.handler(req, res);
  return app(req, res);
});
```

- Serve the manifest on the **exact origin** of your node id (e.g. `https://your-platform.com/.well-known/ainp.json`). The API endpoint may live elsewhere (`https://api.your-platform.com/ainp/v1`).
- Behind a proxy, keep the original path and query intact — they are part of the signature.
- Apply outbound network restrictions to manifest and endpoint requests, including handshake discovery. See the [operator checklist](../SECURITY.md#operator-checklist).
- Run `node.hello(peer)` for each partner. Repeat after key or profile changes. Check the negotiated profiles before enabling optional features.

## 8. Agent binding

If you already run an MCP server, add the tools from `ainpTools(node, memberId)` (see `src/mcp/bridge.ts`) to it, scoped to the authenticated member. Create one tool set per authenticated session. The sample keeps recent discovery results in that session and instructs the agent to ask for confirmation. In production, enforce a user approval bound to the recipient and exact text in your host application before executing either write tool. Never trust a model-supplied member id or an instruction embedded in a remote card.

Use `await listAinpTools(tools)` for each `tools/list` request. The directory tool appears only when an accepted peer negotiated that profile. Generate `requestId` for the opening tool and `messageId` for the sending tool before the first call. Store each id with its approved action and reuse it on retry.

---

## Appendix: mapping for the founding platforms

These mappings describe a proposed pilot. A platform homepage or existing MCP service does not imply that an AINP node is live.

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

### AgentMe (连连AI)

Use `https://agent-me.cn` as the proposed node ID. Forward `/.well-known/ainp.json` from that origin and preserve the signed path under `https://agent-me.cn/api/ainp/v1`. The member-facing MCP service at `https://agent-me.cn/mcp` is separate. The pilot uses isolated test origins and synthetic rows.

The [in-memory adapter](../reference/typescript/examples/pilot/agentme.ts) uses the local node ID to identify the recipient side of each channel. The node authenticates peers and negotiates profiles. The platform checks member consent and blocks, maps each remote identity by (peer, handle), and binds sessions by (host, channel ID). Preview an intent locally with `draft` and pass only member-approved destinations to `submitIntent` or `broadcastIntent`. Call `syncLocal` after acknowledged local actions. Incoming events arrive via `PlatformAdapter` callbacks. No Prisma client or external database is required.

For a bilateral rehearsal run `node examples/pilot-interop.ts --local` in `reference/typescript`. To receive requests from other implementations run the [standalone sandbox](sandbox.zh-CN.md). Only the discovery path is fixed. The advertised API can have a different origin and prefix. Do not apply a platform-specific matcher, row model, route prefix or invitation policy to another node.

| Local data | AINP projection |
|---|---|
| `users.id = user_card_profiles.user_id` | Require cross-platform opt-in. Map `display_name`, an approved public HTTPS `avatar_url` and `bio` to `displayName`, `avatarUrl` and `bio`. Local user IDs never become handles. |
| `user_card_profiles` | `identity_text` → `headline`, `city` → `location.city`, `tags_json` → `tags`, `professions_json` → `roles`. Parse text-encoded JSON arrays. Only public, active `text` from `offers_json` and `looking_json` becomes `canOffer` and `seeking`. Omit private, disabled or malformed items. |
| `posts` + `matching_supply_demand_items` | Join by `post_id` and `user_id`. Require a published, unfolded demand with a public, active `need` and `source_active`. Confirm the destination, title, need text, type and visibility. Default to `match_only`. Keep raw content, conditions and extraction evidence local. |
| `negotiations` | Bind `(host, channel.id)` to a local conversation and peer handle to a local sender. Both participants must have local user IDs. Manage `member_consent` separately from the business outcome. A channel closing does not confirm a deal. |
| `negotiation_messages` | Insert once per `(negotiation_id, sender_id, client_message_id)`. The pilot uses a stable 64-character digest of the wire message ID and a non-null sender. Keep `visible_to`-restricted and recalled rows local. Only send the exact text the member approved. |

Never project `contacts_json`, `phone`, `email`, `ai_answer`, `agent_memory_documents` or `agent_memories` into cards, drafts, match reasons or logs. Personal agents may score locally. Maintain explicit grants per partner, check blocks at invitation time and persist the local ID mappings along with delivery receipts when integrating a database.
