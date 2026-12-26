# AINP — Agent Interconnection Network Protocol

**Version 0.1 (Draft)** · Status: Working Draft · Date: 2026-12

| | |
|---|---|
| **Drafting platforms** | [独行录](https://opcmenu.com) · [AgentMe (连连AI)](https://agent-me.cn) |
| **Founding meeting participants** | Lawrence (独行录) · 杨翰钦, 安凯凯 and 戴桁宇 from AgentMe (连连AI) |
| **Reference implementation** | [`reference/typescript`](../reference/typescript) |
| **JSON Schemas** | [`schemas/`](../schemas) |
| **License** | Apache License 2.0 |

> **Draft scope.** The diagrams, example URLs, nodes, profiles, member roles and platform mappings illustrate a proposed integration. They do not establish that any named platform has deployed AINP or enabled these features. Test against local demo nodes or an explicitly agreed partner endpoint.

> The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY** and **OPTIONAL** are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119) and [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174) when, and only when, they appear in all capitals.

---

## Contents

1. [Introduction](#1-introduction)
2. [Terminology](#2-terminology)
3. [Design principles](#3-design-principles)
4. [Architecture and profiles](#4-architecture-and-profiles)
5. [Core profile](#5-core-profile)
6. [Data model](#6-data-model)
7. [Intent profile](#7-intent-profile)
8. [Channel profile](#8-channel-profile)
9. [Directory profile](#9-directory-profile)
10. [Feedback profile](#10-feedback-profile)
11. [Agent binding (MCP)](#11-agent-binding-mcp)
12. [Privacy and safety](#12-privacy-and-safety)
13. [Security considerations](#13-security-considerations)
14. [Registries](#14-registries)
15. [Conformance](#15-conformance)
- [Appendix A — Complete example exchange](#appendix-a--complete-example-exchange)
- [Appendix B — Mapping an existing platform](#appendix-b--mapping-an-existing-platform)
- [Appendix C — Change log](#appendix-c--change-log)

---

## 1. Introduction

A founder needs a mini-program developer for a community event. The right developer belongs to another network. The founder has no account there, and neither platform wants to share its member database. AINP lets the founder send a request through their existing platform.

AINP is an open protocol that lets independent platforms — *nodes* — exchange **needs** (intents) and **conversations** (channels) on behalf of their members, while each platform keeps full control of its own users, ranking, user interface and business model.

The arrangement resembles email. A person’s AI agent talks to their *home platform*. That platform exchanges signed requests with its peers.

```mermaid
flowchart LR
  subgraph A["Platform A · AgentMe (连连AI)"]
    a1((member)) --- AN[AINP node]
  end
  subgraph B["Platform B (e.g. 独行录)"]
    BN[AINP node] --- b1((member))
    BN --- b2((member))
  end
  subgraph C["Platform C (an OPC community)"]
    CN[AINP node] --- c1((member))
  end
  AN <-- "intents · channels" --> BN
  AN <-- "intents · channels" --> CN
  BN <-- "intents · channels" --> CN
  agent["Personal AI agent (Claude, Codex, WorkBuddy…)"] -. "MCP" .-> AN
```

### 1.1 Scope

- **Accounts.** Each member authenticates with their own platform, including when they use a personal agent.
- **Discovery.** A host returns selected public cards. The optional directory requires separate consent (§12).
- **Agents.** The protocol operates between organizations hosting members. An agent can use its member’s platform through the binding in §11. See the [protocol comparison](../docs/landscape.md).
- **Ranking.** Each platform chooses how to match and rank candidates.

### 1.2 Goals

1. Let a member's need reach the right people on every interconnected platform.
2. Let those people talk, across platforms, with consent.
3. Never require a platform to hand over its user database.
4. Keep the minimal node small with the *core*, *intent* and *channel* profiles.
5. Give agents structured errors with clear recovery options when available.

---

## 2. Terminology

| Term | Meaning |
|---|---|
| **Node** | A platform or organization that speaks AINP. Identified by its HTTPS origin, e.g. `https://opcmenu.com`. |
| **Member** | A person (or a person's digital twin) registered on a node. Members never speak AINP directly. |
| **Home node** | The node a member is registered on. |
| **Peer** | Another node this node exchanges messages with. |
| **Origin node** | In an exchange, the node whose member initiates (submits an intent, opens a channel). |
| **Host node** | In an exchange, the node whose members are being matched or contacted. |
| **Handle** | A pairwise-pseudonymous identifier of a member, issued by its home node to one specific peer (§6.1). |
| **Card** | A consented selection of public profile fields (名片) with direct contact details removed (§6.2). |
| **Intent** | A need broadcast into the network: what a member is looking for (§6.3). |
| **Candidate** | A host's answer to an intent: a card plus a score and reasons (§6.4). |
| **Channel** | A relayed, consent-based conversation between an origin member and a host member (§6.5). |
| **Profile** | An independently implementable feature set of the protocol, like a Bluetooth profile (§4). |
| **Agent** | An AI agent acting for a member through its home node (§11). |

---

## 3. Design principles

1. **Small interface.** Platforms share a wire format and retain control over their internal workflows.
2. **Local matching.** The host receives a need, matches it against local records and returns selected candidates (§7).
3. **Relayed contact.** A handle enables a channel request through the host (§8). The host decides whether it is delivered.
4. **Data minimization.** Nodes scope handles to each peer (§6.1) and remove direct contact details from cards (§6.2). A public profile may still identify its owner.
5. **Consent.** Hosts ask for individual approval or apply the member’s agreed automatic acceptance policy (§8.2).
6. **Profiles.** Nodes negotiate shared features. A request for an unavailable profile returns `unsupported_profile`.
7. **Symmetry.** Each node can act as both origin and host. Direct peering works without a central registry.
8. **Agent-facing errors.** Every error carries `retryable`. Nodes may include `exits` with concrete next steps.
9. **Quality signals.** Each node can measure responses and use the results when ranking peers (§10).

---

## 4. Architecture and profiles

![AINP protocol stack](../docs/images/protocol-stack.svg)

| Profile | Status in v0.1 | Purpose | Defined in |
|---|---|---|---|
| `core` | **REQUIRED** | Node identity, manifest, request signing, peering, errors, versioning | §5 |
| `intent` | RECOMMENDED | Send a need to a host, receive candidates (match on the host side) | §7 |
| `channel` | RECOMMENDED | Relayed conversations between members of different nodes | §8 |
| `directory` | OPTIONAL | Browse a host's opt-in public cards (match on the origin side) | §9 |
| `feedback` | OPTIONAL | Outcome signals for quality and anti-abuse | §10 |

A **minimal interoperable node** implements `core` + `intent` + `channel`.

The two matching modes discussed when the protocol was founded are both first-class:

- **Need-to-host** (`intent`): "here is what my member needs — who on your platform fits?" Best for need-driven platforms (post-a-request, 发帖).
- **Cards-to-origin** (`directory`): "show me the people who opted in to being discoverable." Best for people-driven platforms (browse profiles, dating-style).

Either way, **contact always goes through `channel`.**

### 4.1 Transport

- All calls are HTTPS `POST`/`GET`/`PATCH`/`DELETE` with JSON bodies (`application/json; charset=utf-8`).
- Node ids and endpoints **MUST** use `https`. Implementations **MAY** allow HTTP on `localhost`, `127.0.0.1` or `[::1]` for development only.
- Delivery between nodes is **push-based**: each node calls the other's API. Because both sides are servers, no long-lived connection (WebSocket, long polling) is needed between nodes. A node MAY offer streaming to its *own* clients and agents; that is outside this specification.
- Only the manifest path is relative to the node origin. API paths are relative to the advertised `endpoint` (§5.2). For example, `POST /intents` means `POST https://api.example.com/ainp/v1/intents`.

---

## 5. Core profile

API payload schemas live in [`api.schema.json`](../schemas/api.schema.json). Select a named definition under `$defs` for each request or response. See [the validation guide](README.md) for an offline check of the examples.

### 5.1 Node identity

A node is identified by an **HTTPS origin** (scheme + host + optional port), e.g. `https://opcmenu.com`. The node id is the trust anchor: whoever controls the TLS certificate of that origin controls the node identity. Node ids are compared as serialized origins (lowercase host, default port omitted, no trailing slash).

### 5.2 Manifest

Every node **MUST** serve a manifest at:

```
GET https://<node>/.well-known/ainp.json
```

The manifest is public, unauthenticated, and **SHOULD** be cacheable for up to 10 minutes.

<!-- schema: manifest -->
```json
{
  "ainp": "0.1",
  "node": "https://opcmenu.com",
  "name": "独行录",
  "description": "The discovery network for one-person companies",
  "homepage": "https://opcmenu.com",
  "logo": "https://opcmenu.com/logo.png",
  "endpoint": "https://api.opcmenu.com/ainp/v1",
  "profiles": { "core": "0.1", "intent": "0.1", "channel": "0.1", "directory": "0.1", "feedback": "0.1" },
  "keys": [
    { "id": "k-2026-12", "alg": "Ed25519", "publicKey": "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo" }
  ],
  "intentTypes": ["collaboration", "resource", "service", "talent", "financing", "investment", "chat"],
  "locales": ["zh-CN", "en"],
  "policy": {
    "peering": "open",
    "maxCandidatesPerIntent": 10,
    "channelAcceptance": "auto",
    "termsUrl": "https://opcmenu.com/ainp-terms"
  },
  "contact": { "email": "ainp@opcmenu.com" },
  "updatedAt": "2026-12-09T12:00:00Z"
}
```

Rules:

- `node` **MUST** equal the origin the manifest was fetched from. A verifier **MUST** reject a manifest whose `node` differs.
- `profiles.core` **MUST** be present.
- `keys` **MUST** contain at least one key. Each key id is unique within the manifest and is 1–64 characters long. `publicKey` is the raw 32-byte Ed25519 public key, base64url-encoded without padding. A key MAY carry `notAfter`; verifiers **MUST** reject signatures made with an expired key.
- `endpoint` MAY be on a different host than `node` (e.g. an API subdomain). It is a base URL with no user information, query or fragment. Remove trailing slashes before appending API paths. Clients SHOULD disable redirects on discovery and signed requests to preserve the declared origin and request target.
- `policy.channelAcceptance` is `auto` (channels open immediately) or `member_consent` (the member decides).
- `policy.peering` is `open` (any correctly signed node may call) or `allowlist` (§5.6).

Schema: [`schemas/manifest.schema.json`](../schemas/manifest.schema.json).

### 5.3 Request signing

Every node-to-node API request (everything except the manifest) **MUST** be signed by the sender with one of the Ed25519 keys in its manifest. The signature covers the following **signing string**. Encode these eight lines as UTF-8, joined by `\n` (LF), without a trailing newline. The version in the first line is the exact value of the `AINP-Version` header (`0.1` in this draft).

```
AINP/<AINP-Version>
<HTTP method, uppercase>
<request path including query string, exactly as sent>
<receiver node id>
<sender node id>
<timestamp: Unix seconds>
<nonce>
<base64url(SHA-256(raw request body bytes)), empty body hashes the empty string>
```

The sender adds these headers:

| Header | Value |
|---|---|
| `AINP-Version` | Protocol version, e.g. `0.1` |
| `AINP-Node` | Sender node id |
| `AINP-Key` | Id of the signing key in the sender's manifest |
| `AINP-Timestamp` | Unix seconds in decimal notation (integer) |
| `AINP-Nonce` | At least 128 bits of randomness, base64url without padding |
| `AINP-Signature` | base64url(Ed25519 signature over the UTF-8 signing string) |

The receiver **MUST**:

1. Reject the request if any required signature header is missing or malformed (`unauthenticated`). Reject incompatible major versions as specified in §5.4.
2. Reject if `|now − timestamp| > 300` seconds.
3. On an allowlist node, check the sender's admission before discovery (§5.6). Fetch the sender's manifest from `<AINP-Node>/.well-known/ainp.json` or use a cached copy. Find the key by `AINP-Key`. If a cached manifest lacks the key, refresh it once before rejecting.
4. Rebuild the signing string using **its own node id** as the receiver and verify the signature.
5. Reject a `(sender, nonce)` pair seen within the last 600 seconds (replay). A full cache MUST keep live entries. Receivers unable to record a new nonce SHOULD return `rate_limited`.

Binding the receiver's node id stops a captured request from being replayed to a different node; timestamp + nonce stop replays to the same node. TLS provides confidentiality.

> **Test vector (shape).** For method `post`, path `/ainp/v1/intents`, receiver `https://b.example`, sender `https://a.example`, timestamp `1765000000`, nonce `3q2-7wAAAAAAAAAAAAAAAA` and an empty body, the signing string is:
> ```
> AINP/0.1
> POST
> /ainp/v1/intents
> https://b.example
> https://a.example
> 1765000000
> 3q2-7wAAAAAAAAAAAAAAAA
> 47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU
> ```

**Cross-language verification.** The [signed hello fixture](vectors/hello.json) contains a UTF-8 request body, digest, eight-line signing string, raw public key and signature. Read the body as the exact string stored in the file. Re-serialising the inner JSON can change its bytes. Verify the signature offline using [Ed25519](https://www.rfc-editor.org/rfc/rfc8032.html). Freshness checks belong to live requests. This static timestamp will expire.

### 5.4 Versioning and negotiation

- The protocol version is `MAJOR.MINOR`. Nodes speaking the same MAJOR version **MUST** interoperate; MINOR versions only add optional fields and profiles. (While MAJOR is `0`, breaking changes are possible between MINOR versions and will be announced in the change log.)
- Receivers **MUST** ignore unknown JSON fields. Senders **MUST NOT** rely on unknown fields being understood.
- Each profile is versioned independently in `manifest.profiles`. Two nodes use, per profile, the lower of their two versions; a profile missing on either side is not used.
- A request to a route of an unimplemented profile **MUST** fail with `unsupported_profile`. A request with an incompatible `AINP-Version` MAJOR **MUST** fail with `unsupported_version`.
- Private extensions use the `extensions` object (where available) or `x-`-prefixed values in registries (§14).

### 5.5 Errors

Every non-2xx response **MUST** carry this body:

<!-- schema: error -->
```json
{
  "error": {
    "code": "rate_limited",
    "message": "too many intents from https://agent-me.cn",
    "retryable": true,
    "retryAfter": 42,
    "exits": [
      { "title": "Retry after 42s", "action": "retry_after" }
    ]
  }
}
```

| Field | Rules |
|---|---|
| `code` | A registered code (§14.2) or `x-<name>`. |
| `message` | Human-readable, English RECOMMENDED; MUST NOT contain member PII. |
| `retryable` | `true` only if the same request may succeed later unchanged. |
| `retryAfter` | Seconds; RECOMMENDED with `rate_limited` and `quota_exceeded`. |
| `exits` | OPTIONAL list of next steps `{title, action?, url?}`. Nodes SHOULD include exits whenever a sensible alternative exists (another route, a URL a human can open, waiting for consent). |

> **Why exits?** Callers are increasingly LLM agents. An agent's default reaction to an unexplained 4xx is to retry until timeout. Putting the way out *inside* the error turns a dead end into a decision. (Lesson from operating the 独行录 MCP server.)

Schema: [`schemas/error.schema.json`](../schemas/error.schema.json).

### 5.6 Peering

AINP has no central registry. Two nodes become peers by exchanging `hello`:

`POST /hello`

<!-- schema: HelloRequest -->
```json
{ "manifestUrl": "https://agent-me.cn/.well-known/ainp.json", "message": "Hi from AgentMe (连连AI)" }
```

Response `200`:

<!-- schema: HelloResponse -->
```json
{ "status": "accepted", "node": "https://opcmenu.com", "profiles": { "core": "0.1", "intent": "0.1", "channel": "0.1" } }
```

- `status` is `accepted`, `pending` (an operator must approve) or `rejected`.
- `profiles` lists the profiles both nodes support, at the negotiated version. After a handshake, a caller MUST restrict requests to the profiles present in both manifests and the handshake result. Refresh the agreement with `hello` after changes.
- `manifestUrl`, when present, **MUST** be on the sender's origin.
- On a node with `policy.peering = "open"`, any correctly signed node is treated as accepted, with or without `hello`. On `allowlist`, the only signed route available before acceptance is `POST /hello`. For other signed routes, reject unapproved senders with `peer_not_allowed` before any outbound manifest lookup. Accepted peers still require signature verification.
- A node MAY reject or later revoke a peer at any time (e.g. after abuse reports). Revocation is local: subsequent requests fail with `peer_not_allowed`.
- Nodes SHOULD call `hello` again after rotating keys or changing profiles, so peers can refresh caches.

### 5.7 Idempotency and limits

- `POST /channels` is idempotent on `requestId`; messages are idempotent on `message.id`; intents are keyed by `(origin node, intent.id)`.
- Hosts **SHOULD** rate-limit per peer and answer `rate_limited` with `retryAfter`. The reference defaults per minute are 20 handshakes, 60 intents, 30 channel opens, 300 messages, 60 directory pages and 60 feedback batches.
- Request bodies larger than 256 KiB MAY be rejected with `bad_request`.

---

## 6. Data model

All JSON timestamps are RFC 3339 strings in UTC (`Z` or `+00:00`). All text is UTF-8. Lengths are counted in Unicode code points. Required identifiers, display names, titles, message bodies, tags, roles and reasons must contain at least one non-whitespace character. Web URLs use HTTP or HTTPS without embedded credentials, subject to the stricter rules for origins, endpoints and avatars.

### 6.1 Handle

```
h_Qm9b3lV8pXk2aT0uYw1cZr@opcmenu.com
└──────── opaque ───────┘ └ authority of the home node
```

- Syntax: `<opaque>@<authority>` where `opaque` matches `[A-Za-z0-9_-]{8,64}` and `authority` is the host[:port] of the member's home node id.
- **Pairwise.** A home node **MUST** issue a member different handles towards different peers, and **SHOULD** issue the same handle to the same peer every time (stable). The handles alone do not link the two views. Public fields such as profile URLs or names can still identify the same person across platforms.
- **Scoped.** A host **MUST** reject (`handle_unknown`) a handle that it did not issue to the calling peer. A handle leaked to a third node is useless.
- **Opaque.** Handles **MUST NOT** encode internal ids, phone numbers or anything reversible without the home node's secret.

RECOMMENDED derivation (used by the reference implementation). Throughout this document, `[0:22]` denotes the first 22 characters, with no padding:

```
opaque = "h_" + base64url( HMAC-SHA256( nodeSecret, "ainp-handle|" + peerNodeId + "|" + memberId ) )[0:22]
```

### 6.2 Card

A card contains the public fields a member has agreed to share. A node should omit unnecessary identifying details, including stable profile links when pseudonymity matters.

<!-- schema: card -->
```json
{
  "handle": "h_nTczYLqNYahlIWiKuHGLk6@opcmenu.com",
  "displayName": "阿青",
  "avatarUrl": "https://cdn.opcmenu.com/a/123.png",
  "headline": "独立开发者 · 小程序与 H5",
  "bio": "一人公司，做过 20+ 个微信小程序。",
  "roles": ["opc", "developer"],
  "tags": ["小程序", "前端", "活动报名"],
  "canOffer": "微信小程序开发、活动报名与签到系统、支付接入，两周交付",
  "seeking": "稳定的外包客户与产品合伙人",
  "location": { "city": "杭州", "country": "CN" },
  "languages": ["zh"],
  "profileUrl": "https://opcmenu.com/u/aqing",
  "verified": { "phone": true },
  "updatedAt": "2026-12-01T08:00:00Z"
}
```

| Field | Req. | Notes |
|---|---|---|
| `handle` | ✔ | §6.1 |
| `displayName` | ✔ | ≤ 80 |
| `avatarUrl` | | HTTPS URL |
| `headline` | | ≤ 200, one-line identity |
| `bio` | | ≤ 2000 |
| `roles` | | ≤ 32; registry §14.3 (`founder`, `opc`, `investor`, `developer`, `designer`, `community`, …) |
| `tags` | | ≤ 32 free-form tags |
| `canOffer` | | ≤ 2000. **What this member can provide.** The axis of matching across the network: a need is matched against supply. |
| `seeking` | | ≤ 2000. What this member is looking for. |
| `location` | | `{city?, region?, country? (ISO 3166-1 alpha-2), remote?}` |
| `languages` | | BCP 47 tags |
| `profileUrl` | | Public page on the home platform, for humans |
| `verified` | | Attestations by the home node: `{phone?: bool, identity?: bool, organization?: string}` |

A card **MUST NOT** contain phone numbers, email addresses, messaging-app ids, government ids, precise addresses or internal ids — in any field, including free text. Home nodes **MUST** scrub free text before it leaves (§12.2).

Schema: [`schemas/card.schema.json`](../schemas/card.schema.json).

### 6.3 Intent

<!-- schema: intent -->
```json
{
  "id": "in_5f0c9a7e2b8d4c1fa3e6",
  "type": "talent",
  "title": "找能做微信小程序的开发者，给 OPC 社区做活动报名系统",
  "detail": "需要报名、签到、支付，一个月内上线",
  "tags": ["小程序", "活动报名", "支付"],
  "locale": "zh-CN",
  "location": { "city": "杭州", "remote": true },
  "requester": { "handle": "h_Pq3sV0mXc9LrT2bYw8nKa1@agent-me.cn", "displayName": "林一", "headline": "OPC 社区主理人" },
  "visibility": "broadcast",
  "createdAt": "2026-12-09T12:00:00Z",
  "expiresAt": "2026-12-12T12:00:00Z",
  "extensions": {}
}
```

| Field | Req. | Notes |
|---|---|---|
| `id` | ✔ | ≤ 128, unique within the origin node. The same id MAY be sent to several hosts. |
| `type` | ✔ | Registry §14.1 or `x-<name>`, where `name` matches `[a-z0-9][a-z0-9_-]{0,47}` |
| `title` | ✔ | ≤ 200 |
| `detail` | | ≤ 4000 |
| `tags`, `locale`, `location` | | |
| `requester` | ✔ | Card of the requesting member; its handle **MUST** be issued by the origin node to this host. |
| `visibility` | ✔ | `match_only`: the host matches and returns candidates but shows nothing to its members. `broadcast`: the host MAY additionally show the intent to its members (e.g. in an "external needs" feed), who may then open channels to the requester. |
| `createdAt`, `expiresAt` | ✔ | The expiry timestamp must follow the creation timestamp. Hosts **MUST** reject expired intents and **SHOULD** stop showing broadcast intents after `expiresAt`. |
| `extensions` | | Private, namespaced extension data |

Schema: [`schemas/intent.schema.json`](../schemas/intent.schema.json).

### 6.4 Candidate

<!-- schema: candidate -->
```json
{
  "card": { "handle": "h_nTczYLqNYahlIWiKuHGLk6@opcmenu.com", "displayName": "阿青", "canOffer": "小程序开发、活动报名" },
  "score": 0.94,
  "reasons": ["canOffer: 微信小程序 / 活动报名", "role fits talent"]
}
```

- `score` is in `[0, 1]`, host-relative. It is **not** comparable across hosts; origins SHOULD calibrate per peer using feedback (§10.3).
- `reasons` (up to 5 strings, each at most 200 code points) explain the match to humans and agents and SHOULD be provided.

### 6.5 Channel

<!-- schema: channel -->
```json
{
  "id": "ch_kpB2H5d7KfpMWf_MG4mx5Q",
  "host": "https://opcmenu.com",
  "origin": "https://agent-me.cn",
  "from": { "handle": "h_Pq3sV0mXc9LrT2bYw8nKa1@agent-me.cn", "displayName": "林一" },
  "to": "h_nTczYLqNYahlIWiKuHGLk6@opcmenu.com",
  "intentId": "in_5f0c9a7e2b8d4c1fa3e6",
  "state": "open",
  "createdAt": "2026-12-09T12:01:00Z",
  "updatedAt": "2026-12-09T12:01:00Z"
}
```

- `id` is minted by the host (16–128 characters) and **MUST** contain at least 128 bits of randomness (it is used as a network-wide key).
- `from` is the origin member's card; `to` is the host member's handle.

### 6.6 Message

<!-- schema: message -->
```json
{
  "id": "3b0f9a39-5d2e-4bb1-9a53-1d0c2b7f8e11",
  "channelId": "ch_kpB2H5d7KfpMWf_MG4mx5Q",
  "from": "h_nTczYLqNYahlIWiKuHGLk6@opcmenu.com",
  "text": "可以！报名+签到+支付我做过很多，两周能出第一版。",
  "sentAt": "2026-12-09T12:03:00Z"
}
```

- `id` is generated by the sender, globally unique (UUID RECOMMENDED); receivers deduplicate on it.
- `text` is plain text, 1–4000 code points. Rich content, attachments and read receipts are reserved for a future version.

---

## 7. Intent profile

**Need-to-host matching.** The origin sends one of its members' needs; the host matches it against its own members and returns candidates.

```mermaid
sequenceDiagram
  autonumber
  participant M as Member at AgentMe (连连AI)
  participant O as AgentMe (连连AI) origin
  participant H as Host node (独行录)
  participant U as Host members
  M->>O: post a need
  O->>H: POST /intents {intent}  (signed)
  H->>H: verify signature · rate-limit · match with own algorithm
  H-->>O: 200 {candidates: [card + score + reasons]}
  opt visibility = broadcast
    H-->>U: show in "external needs" feed
  end
  O-->>M: show candidates (pseudonymous handles, no contact details)
```

### 7.1 Submit an intent

`POST /intents`

<!-- schema: SubmitIntentRequest -->
```json
{
  "intent": {
    "id": "in_5f0c9a7e2b8d4c1fa3e6",
    "type": "talent",
    "title": "找能做微信小程序的开发者，给 OPC 社区做活动报名系统",
    "requester": { "handle": "h_Pq3sV0mXc9LrT2bYw8nKa1@agent-me.cn", "displayName": "林一" },
    "visibility": "match_only",
    "createdAt": "2026-12-09T12:00:00Z",
    "expiresAt": "2026-12-12T12:00:00Z"
  },
  "maxCandidates": 5
}
```

Host behaviour:

1. Validate the intent (§6.3). The requester handle's authority **MUST** be the calling node's (`bad_request` otherwise).
2. Match using any algorithm — keyword, embeddings, a learned ranker, an LLM judge or a person.
3. Only include members who have **opted in** to cross-network matching (§12.1).
4. `maxCandidates` is an optional integer from 1 to 50, defaulting to `policy.maxCandidatesPerIntent`. Return at most `min(maxCandidates, policy.maxCandidatesPerIntent, 50)` candidates, best first.
5. If `visibility = "broadcast"`, the host MAY surface the intent to its members.

Response `200`:

<!-- schema: SubmitIntentResponse -->
```json
{
  "intentId": "in_5f0c9a7e2b8d4c1fa3e6",
  "candidates": [
    {
      "card": { "handle": "h_nTczYLqNYahlIWiKuHGLk6@opcmenu.com", "displayName": "阿青" },
      "score": 0.94,
      "reasons": ["canOffer: 小程序开发 / 活动报名"]
    }
  ],
  "expiresAt": "2026-12-12T12:00:00Z"
}
```

An empty `candidates` array is a valid, successful answer.

The host upserts one current snapshot per `(origin node, intent.id)`. The requester handle MUST stay the same. An origin updating the snapshot SHOULD advance `createdAt`. The host MUST reject an older snapshot or a change of requester with `409 conflict`. At the same timestamp, `match_only` takes precedence over `broadcast`. Other ties replace the current snapshot. A successful update may recompute candidates but MUST NOT create a second feed entry. Changing to `match_only` removes any previous broadcast.

Withdrawal takes precedence over updates. A submission matching a retained withdrawal marker (§7.2) MUST return `409 conflict` before matching or publication.

### 7.2 Withdraw an intent

`DELETE /intents/{intentId}` returns `200`. The `deleted` flag is false when there was no matching intent for the calling node.

<!-- schema: WithdrawIntentResponse -->
```json
{ "deleted": true }
```

The host MUST remove the broadcast from view and retain a withdrawal marker for `(origin node, intentId)`, even if deletion arrives before submission or is repeated. A repeated deletion MUST NOT shorten retention. Keep the marker at least until the latest expiry across accepted snapshots or for 24 hours after withdrawal, whichever is later. If no copy exists, cover the expected delivery and retry window (at least 24 hours, 72 hours in the reference implementation). The marker requires no member or intent content.

If an edit shortens the expiry, a host MUST prevent older snapshots from reappearing between the new and old expiry times. The reference store retains only a marker during that interval.

An origin MUST stop retrying a withdrawn intent and use a fresh id to republish. Withdraw from every attempted destination, including peers whose acknowledgement was lost. Channels already opened are unaffected.

### 7.3 Fan-out

To reach the whole network, an origin sends the same intent (same `id`, different pairwise `requester.handle`) to every accepted peer that supports `intent`, in parallel. Each host answers independently; failures of one host do not affect the others.

---

## 8. Channel profile

A **channel** is a conversation between an origin member and a host member, relayed by both home nodes. Members can exchange messages without disclosing their phone numbers or email addresses. Message text, including the opener, may itself contain identifying information.

```mermaid
sequenceDiagram
  autonumber
  participant A as 林一 @ AgentMe (连连AI)
  participant O as AgentMe (连连AI) node
  participant H as 独行录 node
  participant B as 阿青 @ 独行录
  A->>O: contact candidate + opener
  O->>H: POST /channels {requestId, from, to, opener}
  H->>B: channel request (opener)
  H-->>O: 201 {channel: state = pending | open}
  B->>H: reply (implicit accept)
  H->>O: PATCH /channels/{id} {state: open}
  H->>O: POST /channels/{id}/messages {message}
  O->>A: deliver message
  A->>O: reply
  O->>H: POST /channels/{id}/messages {message}
  H->>B: deliver message
```

### 8.1 Open a channel

`POST /channels`

<!-- schema: OpenChannelRequest -->
```json
{
  "requestId": "7c1d4c0e-6a54-4f0c-9b9e-1f2f7a0c3d11",
  "from": { "handle": "h_Pq3sV0mXc9LrT2bYw8nKa1@agent-me.cn", "displayName": "林一" },
  "to": "h_nTczYLqNYahlIWiKuHGLk6@opcmenu.com",
  "intentId": "in_5f0c9a7e2b8d4c1fa3e6",
  "opener": { "text": "你好！我在 AgentMe（连连AI）上做 OPC 社区，想做一个活动报名小程序，方便聊聊吗？" }
}
```

Host behaviour:

1. `from.handle` **MUST** be issued by the calling node; `to` **MUST** be a handle this host issued to the calling node (`handle_unknown` otherwise).
2. `requestId` is a nonempty string of at most 128 characters. If a channel with the same `(origin, requestId)` exists, return it with `200` (idempotent).
3. Mint the channel id, deliver the opener to the member, and decide the initial state per its policy: `open` (auto), `pending` (member consent) or `declined`.
4. Return `201` with a `ChannelResponse` wrapping the channel (§6.5, Appendix A).

`intentId` is optional; a channel may also start from a directory card or a broadcast intent.

### 8.2 States

```mermaid
stateDiagram-v2
  [*] --> pending: POST /channels
  [*] --> open: POST /channels (auto policy)
  pending --> open: host member accepts or replies
  pending --> declined: host member declines
  pending --> closed: either side withdraws
  open --> closed: either side closes
  declined --> [*]
  closed --> [*]
```

- Only the **host** side may move `pending → open` or `pending → declined`.
- **Either** side may move `pending|open → closed`.
- A host member replying to a pending channel **implicitly accepts** it: the host node MUST first send `PATCH {state: "open"}` and then the message.

`PATCH /channels/{id}` accepts `open`, `declined` or `closed` with an optional reason of up to 500 characters. A successful response is `200` with a `ChannelResponse`.

<!-- schema: UpdateChannelRequest -->
```json
{ "state": "open", "reason": "Accepted by recipient" }
```

Repeating a transition to the current state is a no-op (`200`). Other invalid transitions fail with `conflict`.

Both `closed` and `declined` are irreversible. In particular, `PATCH {state: "open"}` on a closed channel MUST return `409 conflict`. If an acceptance and a close cross, both sides MUST preserve the close, including when a delayed acceptance receipt arrives. Serialize local state changes and recheck the latest state before applying a receipt.

After `conflict` or `channel_not_open` on a decision or message, the sender SHOULD read the channel (§8.5). If the same channel and participants are confirmed in a terminal state, update any non-terminal local copy and notify the local application. Return the original write error to the caller.

### 8.3 The opener

The opener is the only message an origin member can send before the channel is `open`. Both nodes record it as the first message of the channel with the deterministic id:

```
opener_ + base64url(SHA-256(originNodeId + "|" + requestId))[0:22]
```

This mirrors common anti-harassment practice: one introduction, then the recipient decides.

### 8.4 Messages

`POST /channels/{id}/messages` takes a `SendMessageRequest` wrapping the message (§6.6). See Appendix A for an exchange. The response is `202` with `{"accepted":true}`. The receiver MAY set `duplicate: true` on repeated delivery.

- Both nodes implement this route; it is used in both directions.
- The receiver **MUST** check that `message.channelId` equals `{id}`, that the caller is the other participant node of the channel, and that `message.from` is the remote participant's handle.
- Messages to a channel that is not `open` **MUST** fail with `channel_not_open`.
- Receivers **MUST** deduplicate on `message.id`.

### 8.5 Read a channel

`GET /channels/{id}` returns `200` with a `ChannelResponse`, the same envelope as §8.1.

Only participant nodes may read a channel. Useful for state reconciliation after outages.

---

## 9. Directory profile

**Cards-to-origin matching.** A host exposes the cards of members who explicitly opted in to a public cross-network directory; the origin browses or matches them itself. Contact still goes through §8.

`GET /directory/cards?q=AI&roles=investor&tags=AI&limit=1` returns `200`. Pass `nextCursor` as the next request's `cursor`. Its absence marks the end of the result set.

<!-- schema: DirectoryResponse -->
```json
{
  "cards": [
    { "handle": "h_SjJyS01ST2tnb19NUmVMSg@agent-me.cn", "displayName": "陈总", "roles": ["investor"], "tags": ["AI"] }
  ],
  "nextCursor": "c_2"
}
```

- `q` free text; `roles` and `tags` may repeat; `limit` 1–50 (default 20); `cursor` is opaque.
- Only opted-in members (§12.1). Handles are pairwise as always.
- Hosts **SHOULD** rate-limit directory paging more strictly than intents, and MAY cap total pages per peer per day.

> Peer-scoped handles restrict protocol access. Public fields can still be copied or correlated. Limit the fields exposed and monitor directory access.

---

## 10. Feedback profile

### 10.1 Sending feedback

`POST /feedback`

<!-- schema: FeedbackRequest -->
```json
{
  "events": [
    { "type": "channel.replied", "channelId": "ch_kpB2H5d7KfpMWf_MG4mx5Q", "intentId": "in_5f0c9a7e2b8d4c1fa3e6", "at": "2026-12-09T12:05:00Z" },
    { "id": "ev_deal_42", "type": "deal.completed", "channelId": "ch_kpB2H5d7KfpMWf_MG4mx5Q", "at": "2026-12-20T09:00:00Z", "note": "signed" },
    { "type": "report.spam", "handle": "h_SjJyS01ST2tnb19NUmVMSg@agent-me.cn", "at": "2026-12-09T13:00:00Z" }
  ]
}
```

Response `202` confirms the full batch. The accepted count equals the number of submitted events.

<!-- schema: FeedbackResponse -->
```json
{ "accepted": 3 }
```

Send 1–100 events per request (§14.4). An event MAY include an `id` of 1–128 characters with at least one non-whitespace character. Senders SHOULD generate a unique id per event and reuse it on every retry.

Receivers MUST deduplicate within and across batches by `(sending node, id)`. For events without an id, use `(sending node, type, channelId, intentId, handle, at)`, treating each omitted field as absent. Keep `at` stable on retry. A note change alone does not create another event. Only new events reach the application and affect statistics. The `accepted` count includes duplicates.

### 10.2 Use

Feedback flows from origin to host ("your candidate replied / we closed a deal / this was spam") and from host to origin ("your member was reported"). Receivers use it to improve matching, to protect members, and to decide whether to keep peering.

### 10.3 Peer quality (non-normative)

An origin can compute a peer’s **reply rate** as the share of channels it initiated with that peer that received a reply. Report the sample size and time window alongside the rate. Each origin decides how to weigh this measure, acceptance, completions and reports in its own ranking.

---

## 11. Agent binding (MCP)

Members increasingly act through personal AI agents (Claude, ChatGPT, Codex, Cursor, WorkBuddy, …). AINP does not ask those agents to hold keys or speak AINP. Instead:

> **An agent talks to its member's home node (typically over MCP with OAuth). The home node talks AINP to the network.**
> This is the mail-client / mail-server split: MUA ↔ MTA.

A node that offers an MCP server SHOULD expose the following tools for negotiated profiles. Names are RECOMMENDED for cross-platform familiarity.

| Tool | Maps to | Side effects |
|---|---|---|
| `ainp_list_peers` | local peer table + §10.3 stats | none |
| `ainp_find_people` | fan-out `POST /intents` (§7.3) | creates intents |
| `ainp_browse_directory` | `GET /directory/cards` | none |
| `ainp_open_channel` | `POST /channels` | **sends a message** |
| `ainp_send_message` | `POST /channels/{id}/messages` | **sends a message** |
| `ainp_list_channels` / `ainp_read_channel` | local channel store | none |

Requirements for agent-facing tools:

- Tools that send text to another person **MUST** require the agent to obtain the member's confirmation of the exact text (state this in the tool description).
- `ainp_open_channel` accepts an optional `requestId`. `ainp_send_message` accepts an optional `messageId` mapped to `message.id`. For retryable writes, supply a unique id on the first call. After a timeout or lost receipt the caller MUST reuse that id with the same recipient and content. Each HTTP attempt still uses a fresh nonce. An MCP request id alone provides no delivery deduplication.
- List `ainp_browse_directory` only if an accepted peer negotiated `directory`. Check the selected peer again at invocation. For a Basic peer return `unsupported_profile` with an exit directing the caller to `ainp_find_people`.
- Errors returned to agents **SHOULD** be the AINP error body (§5.5) so that `retryable` and `exits` reach the model.
- Agents **MUST NOT** be given handles that were issued to other members, nor the node's signing keys.

A dependency-free MCP bridge is included in the reference implementation ([`src/mcp/bridge.ts`](../reference/typescript/src/mcp/bridge.ts)).

**Individuals as nodes.** Nothing prevents a single person from running a one-member node (for example, a self-hosted agent with its own domain). It is a node like any other; peers decide whether to accept it.

---

## 12. Privacy and safety

### 12.1 Opt-in

- Home nodes **MUST** obtain members' consent, under their own terms, before including them in cross-network matching (`intent`) and, separately, in the public directory (`directory`). Directory exposure SHOULD default to off.
- Members **MUST** be able to opt out at any time; hosts then stop returning them and SHOULD close their open channels on request.

### 12.2 Data minimisation

- Share only fields required for the agreed profiles. Review optional URLs, extensions, feedback notes and candidate explanations for identifying data.
- Home nodes **MUST** scrub contact details (phone numbers, emails, government ids) from every free-text field of cards, intents and candidate reasons before sending. The reference [scrubber](../reference/typescript/src/privacy/scrub.ts) recognizes a limited set of patterns used by 独行录. Adapters need additional checks for local identifiers, postal addresses, messaging accounts and contact details written in unusual formats.
- Message text is written by members to each other and is not scrubbed by the protocol; nodes MAY apply their own content policy, especially to openers.
- Nodes **MUST NOT** use cards or intents received from a peer for purposes other than matching and facilitating contact (e.g. no resale, no bulk import as "users", no training of models on peer data without agreement). Peering terms (`policy.termsUrl`) SHOULD state this.

### 12.3 Consent and blocking

- Hosts decide channel acceptance per their policy (§8.2) and **MUST** honour members' blocks: a blocked origin member's channel requests fail with `member_unavailable` (or are silently declined).
- Either member can close a channel at any time.

### 12.4 Abuse controls

- Per-peer rate limits (§5.7) and opener-only-until-accepted (§8.3) bound unsolicited contact.
- Hosts SHOULD apply their existing anti-spam measures to inbound openers.
- `report.spam` / `report.abuse` feedback (§10) SHOULD be reviewed; repeated abuse is grounds for de-peering.

### 12.5 Compliance

Before connecting live systems, partners should agree on their respective data handling roles, consent, retention, deletion, incident reporting and any cross-border transfers. Review these arrangements under the laws applicable to the deployment.

---

## 13. Security considerations

- **Node identity.** Verify the HTTPS origin, the manifest and each request signature (§5.3). The signature authenticates the node. The home platform authenticates the member.
- **Replay.** Check the timestamp, nonce and receiver binding. Multiple server instances need a shared nonce store.
- **Handle spoofing.** Hosts verify that `requester.handle` / `from.handle` authorities match the calling node, and that `to` handles were issued to that caller.
- **Key rotation.** Publish both public keys under distinct ids before changing the active signer. Set `notAfter` on the retiring key, refresh peers with `hello` and remove the old key after the overlap. For a compromised key, revoke it immediately and coordinate cache invalidation with peers.
- **Discovery.** Restrict outbound connections to approved destinations at the network boundary, including discovery during `POST /hello`. The reference client caps manifests at 256 KiB and caches up to 1,000 entries.
- **Denial of service.** Rate limits, body size limits, short timeouts on outbound calls, and caching of peer manifests.
- **Injection into agents.** Intent and message text is untrusted input. Agent bindings SHOULD mark remote content as such in their prompts and never execute instructions found in it.
- **Enumeration.** Pairwise, non-sequential handles and opt-in directories limit enumeration; directory paging SHOULD be capped.

---

## 14. Registries

Registries are maintained in this repository. New values are added by pull request (see [GOVERNANCE.md](../GOVERNANCE.md)). Private values use the `x-` prefix.

### 14.1 Intent types

| Value | Meaning | 中文 |
|---|---|---|
| `collaboration` | Find partners or co-founders | 找合作 |
| `resource` | Find resources or introductions | 找资源 / 对接 |
| `service` | Find a product or service provider | 找产品 / 服务 |
| `talent` | Find someone to do work: gig, freelance, hire | 找人做事（兼职 / 外包 / 招聘） |
| `financing` | Raise money | 融资 |
| `investment` | Find deals to invest in | 找项目投资 |
| `question` | Ask a question | 求解答 |
| `chat` | Talk to someone, find inspiration | 找人聊聊 |
| `event` | Find speakers, guests, co-hosts | 找嘉宾 / 组局 |
| `other` | Anything else | 其他 |

### 14.2 Error codes

| Code | HTTP | Retryable | Meaning |
|---|---|---|---|
| `bad_request` | 400 | no | Malformed or invalid payload |
| `unauthenticated` | 401 | no | Missing/invalid signature, stale timestamp, replayed nonce |
| `peer_not_allowed` | 403 | no | Caller is not an accepted peer |
| `content_rejected` | 403 | no | Content violates the host's policy |
| `not_found` | 404 | no | Unknown route, intent or channel |
| `handle_unknown` | 404 | no | Handle not issued to this caller |
| `conflict` | 409 | no | Invalid state transition |
| `channel_not_open` | 409 | no | Channel is pending, declined or closed |
| `member_unavailable` | 410 | no | Member left, opted out or blocked the requester |
| `unsupported_version` | 426 | no | Incompatible protocol MAJOR version |
| `rate_limited` | 429 | yes | Too many requests; see `retryAfter` |
| `quota_exceeded` | 429 | maybe | A business quota (e.g. daily contacts) is exhausted; see `exits` |
| `internal` | 500 | yes | Unexpected failure |
| `unsupported_profile` | 501 | no | Route belongs to a profile this node does not implement |

### 14.3 Roles (initial)

`founder`, `opc` (one-person company), `investor`, `developer`, `designer`, `marketer`, `community` (organizer), `mentor`, `freelancer`, `agency`, `student`, `speaker`.

### 14.4 Feedback event types

`candidate.viewed`, `channel.accepted`, `channel.declined`, `channel.replied`, `deal.completed`, `report.spam`, `report.abuse`.

---

## 15. Conformance

A node is **AINP 0.1 conformant** for a profile if it implements every MUST of that profile and of `core`. Conformance levels for marketing and directories:

| Level | Profiles |
|---|---|
| **AINP Basic** | core + intent + channel |
| **AINP Full** | core + intent + channel + directory + feedback |

The reference implementation's test-suite ([`reference/typescript/test`](../reference/typescript/test)) doubles as an executable description of the expected behaviour. A standalone conformance runner is planned (see the [roadmap](../ROADMAP.md)).

---

## Appendix A — Complete example exchange

`AgentMe (连连AI)` (node `https://agent-me.cn`, endpoint `https://agent-me.cn/api/ainp/v1`) asks `独行录` (`https://opcmenu.com`, endpoint `https://api.opcmenu.com/ainp/v1`) for a mini-program developer. The platform domains identify the drafters. The accounts are fictional and the AINP routes illustrate a proposed integration. Signature headers are abbreviated. Regenerate the keys, timestamps, nonces and signatures for a live exchange.

**1. Hello**

<!-- schema: HelloRequest -->
```http
POST /ainp/v1/hello HTTP/1.1
Host: api.opcmenu.com
AINP-Version: 0.1
AINP-Node: https://agent-me.cn
AINP-Key: k-2026-12
AINP-Timestamp: 1796817600
AINP-Nonce: 3q2-7wAAAAAAAAAAAAAAAA
AINP-Signature: 0n5c…Qw
Content-Type: application/json; charset=utf-8

{"manifestUrl":"https://agent-me.cn/.well-known/ainp.json"}
```

<!-- schema: HelloResponse -->
```http
HTTP/1.1 200 OK

{"status":"accepted","node":"https://opcmenu.com","profiles":{"core":"0.1","intent":"0.1","channel":"0.1","directory":"0.1","feedback":"0.1"}}
```

**2. Intent**

<!-- schema: SubmitIntentRequest -->
```http
POST /ainp/v1/intents HTTP/1.1
…signature headers…

{"intent":{"id":"in_5f0c9a7e2b8d4c1fa3e6","type":"talent","title":"找能做微信小程序的开发者，给 OPC 社区做活动报名系统","tags":["小程序","活动报名"],"requester":{"handle":"h_Pq3sV0mXc9LrT2bYw8nKa1@agent-me.cn","displayName":"林一","headline":"OPC 社区主理人"},"visibility":"broadcast","createdAt":"2026-12-09T12:00:00Z","expiresAt":"2026-12-12T12:00:00Z"},"maxCandidates":3}
```

<!-- schema: SubmitIntentResponse -->
```http
HTTP/1.1 200 OK

{"intentId":"in_5f0c9a7e2b8d4c1fa3e6","candidates":[{"card":{"handle":"h_nTczYLqNYahlIWiKuHGLk6@opcmenu.com","displayName":"阿青","headline":"独立开发者 · 小程序与 H5","bio":"一人公司，做过 20+ 个微信小程序。合作请加我 [phone hidden]","roles":["opc","developer"],"canOffer":"微信小程序开发、活动报名与签到系统、支付接入，两周交付"},"score":0.994,"reasons":["canOffer: 微信小程序 / 活动报名","role fits talent"]}],"expiresAt":"2026-12-12T12:00:00Z"}
```

**3. Open channel** — `独行录` opens immediately (`channelAcceptance: auto`).

<!-- schema: OpenChannelRequest -->
```http
POST /ainp/v1/channels HTTP/1.1
…signature headers…

{"requestId":"7c1d4c0e-6a54-4f0c-9b9e-1f2f7a0c3d11","from":{"handle":"h_Pq3sV0mXc9LrT2bYw8nKa1@agent-me.cn","displayName":"林一"},"to":"h_nTczYLqNYahlIWiKuHGLk6@opcmenu.com","intentId":"in_5f0c9a7e2b8d4c1fa3e6","opener":{"text":"你好！方便聊聊活动报名小程序吗？"}}
```

<!-- schema: ChannelResponse -->
```http
HTTP/1.1 201 Created

{"channel":{"id":"ch_kpB2H5d7KfpMWf_MG4mx5Q","host":"https://opcmenu.com","origin":"https://agent-me.cn","from":{"handle":"h_Pq3sV0mXc9LrT2bYw8nKa1@agent-me.cn","displayName":"林一"},"to":"h_nTczYLqNYahlIWiKuHGLk6@opcmenu.com","intentId":"in_5f0c9a7e2b8d4c1fa3e6","state":"open","createdAt":"2026-12-09T12:01:00Z","updatedAt":"2026-12-09T12:01:00Z"}}
```

**4. Reply** — now `独行录` calls `AgentMe (连连AI)`.

<!-- schema: SendMessageRequest -->
```http
POST /api/ainp/v1/channels/ch_kpB2H5d7KfpMWf_MG4mx5Q/messages HTTP/1.1
Host: agent-me.cn
AINP-Node: https://opcmenu.com
…signature headers…

{"message":{"id":"3b0f9a39-5d2e-4bb1-9a53-1d0c2b7f8e11","channelId":"ch_kpB2H5d7KfpMWf_MG4mx5Q","from":"h_nTczYLqNYahlIWiKuHGLk6@opcmenu.com","text":"可以！两周能出第一版。","sentAt":"2026-12-09T12:03:00Z"}}
```

<!-- schema: SendMessageResponse -->
```http
HTTP/1.1 202 Accepted

{"accepted":true}
```

---

## Appendix B — Mapping an existing platform

How the concepts of the two founding platforms map onto AINP (illustrative):

| AINP | 独行录 (opcmenu) | AgentMe (连连AI) |
|---|---|---|
| Node | `https://opcmenu.com` | `https://agent-me.cn` with proposed endpoint `https://agent-me.cn/api/ainp/v1` |
| Member | User (App / Web / Mini-program / MCP agent) | `users` joined to `user_card_profiles` by `users.id = user_id`. Local MCP entry point at `https://agent-me.cn/mcp` |
| Card | 名片 (`get_my_card`): nickname, bio, `canOffer`, personas, location | Approved `users.display_name`, `avatar_url` and `bio`. Map `identity_text` → `headline`, `city` → `location.city`, `tags_json` → `tags` and `professions_json` → `roles` |
| `canOffer` / `seeking` | `canOffer` / "在找什么" | Public, matching-enabled text in `offers_json` / `looking_json` |
| Intent | Need (需求互换): `EXPERIENCE`, `QA`, `RESOURCE`, `COLLAB`, `FINANCING`, `CHAT`, `GIG`, `OTHER` → `service`, `question`, `resource`, `collaboration`, `financing`, `chat`, `talent`, `other` | Published, unfolded `posts` joined to active public `matching_supply_demand_items` on `post_id` and author. Send only the approved title and need text to the selected peer |
| Host-side matching | Central recommender + LLM pair judge + personal agents | Local ranking and personal-agent scoring with private context kept on the host |
| Channel | `contact_need` → `conversationId` → `send_message` | Map `(host, channel.id)` to a local `negotiations.id`. Store approved and delivered messages in `negotiation_messages` |
| `channelAcceptance` | `auto` (opening a conversation is immediate, bounded by daily quotas) | `member_consent` in the pilot. The member reviews the recipient and exact outgoing text |
| `quota_exceeded` + `exits` | Daily opener quota (429) with exits (invite link, redeem) | — |

The pilot keeps AINP consent and delivery state separate from local deal confirmation. Deduplicate by `(negotiation_id, sender_id, client_message_id)` with a non-null local sender. Keep `contacts_json`, `phone`, `email`, `ai_answer`, `agent_memory_documents`, `agent_memories` and private or recalled messages local. The proposed AINP routes require deployment, including the manifest at `https://agent-me.cn/.well-known/ainp.json`.

See [docs/integration-guide.md](../docs/integration-guide.md) for a step-by-step integration plan.

---

## Appendix C — Change log

| Version | Date | Changes |
|---|---|---|
| 0.1 | 2026-12 | Initial working draft covering core, intent, channel, directory and feedback profiles; MCP agent binding. |
