# AINP reference implementation (TypeScript)

A single-process AINP v0.1 draft node in TypeScript with **zero runtime dependencies**. It uses Node built-ins and in-memory demo data.

- [Node.js **22.18**](https://nodejs.org/download/release/v22.18.0/docs/api/typescript.html) or **24** runs the `.ts` sources directly (type stripping) — no build step.
- `npm ci` only pulls `typescript` and `@types/node` for type checking.

## Run

```bash
node examples/demo.ts            # three local platforms, full walkthrough
node examples/pilot-interop.ts --local  # isolated Stage 1 checks, JSON on stdout
node examples/sandbox.ts --local  # keep a Basic node running on a loopback port
node examples/mcp-server.ts      # MCP server on stdio for your AI agent
npm test                         # serial test suite
node examples/wire.ts            # example JSON Lines from a signed HTTP exchange
npm ci && npm run typecheck  # type check
```

Set `AINP_DEBUG=1` to log node activity to stderr.

## Stage 1 pilot

Run `npm run --silent pilot -- --local` for a loopback-only check, even in a shell with peer settings. Without peer settings, `npm run --silent pilot` runs the same check. Two Basic nodes exchange signed requests, and a control node checks admission and handle isolation. All three use fictional data. The [AgentMe adapter](examples/pilot/agentme.ts) models local database rows in memory. The [独行录 fixture](examples/pilot/fixtures.ts) uses public card fields and the demo matcher.

The JSON report contains `mode`, `ok`, individual `checks` and aggregate `metrics`. The process exits nonzero on failure. Local counts include retries and deliberate failure cases. A zero private-marker count applies to the synthetic fixtures only.

For an agreed **test** peer, follow the [pilot setup](../../docs/pilot.zh-CN.md). Supplying `AINP_PEER_URL` selects the active checks. Set the local origin and advertised API using `AINP_NODE_URL` and `AINP_ENDPOINT`. The probe discovers the other API from its manifest, including cross-origin deployments. You may additionally pin it using `AINP_PEER_ENDPOINT`. The probe accepts either invitation policy, requires Basic to be negotiated, sends one synthetic `match_only` intent and withdraws it. It sends no invitations or messages.

## Standalone sandbox

From this directory run `npm run --silent sandbox -- --local`. Read the origin from the first JSON line. Use it for discovery. Run `uv run --with 'cryptography>=42' python scripts/check-interop.py` from the repository root for a separate, self-contained Python check, or append the running loopback origin to check that instance. The Python peer signs its own HTTP requests and verifies the callbacks without importing this SDK.

For a dedicated HTTPS test origin, set `AINP_NODE_URL`, `AINP_ENDPOINT`, `AINP_KEY_FILE` and `AINP_HANDLE_SECRET`, then run `node examples/sandbox.ts` behind a reverse proxy. Admission defaults to an empty allowlist. Configure `AINP_ALLOWLIST` or `AINP_ALLOWLIST_FILE`, or explicitly choose `AINP_PEERING=open` in an isolated test environment. See the [operator and peer guide](../../docs/sandbox.zh-CN.md) for controls, test scenarios and limitations.

## Layout

| Path | What |
|---|---|
| `src/protocol/` | Wire types, constants, error type, validators (spec §5–§6, §14) |
| `src/crypto/` | Ed25519 keys, request signing + nonce cache (§5.3), pairwise handles (§6.1) |
| `src/transport/` | Signed HTTP client with manifest cache, per-peer rate limiter |
| `src/node/` | `AinpNode` (server + local API), `PlatformAdapter`, `AinpStore` + `MemoryStore` |
| `src/match/` | Tiny Chinese/English keyword matcher (replace with your recommender) |
| `src/privacy/` | Contact-detail scrubbing, ported from 独行录 |
| `src/mcp/` | Dependency-free MCP stdio bridge exposing a node to an agent (§11) |
| `examples/` | Demo platforms, fictional members, demo network, pilot, standalone sandbox, MCP server |
| `test/` | Crypto, network behaviour, MCP bridge |

## Minimal node

```ts
import http from 'node:http';
import { AinpNode, keywordMatch } from './src/index.ts';

const members = [{ id: 'u1', discoverable: true, card: { displayName: 'Ada', canOffer: 'React and mini-program development' } }];

const node = new AinpNode({
  node: 'https://example.com',
  name: 'Example',
  handleSecret: process.env.AINP_HANDLE_SECRET!,
  adapter: {
    matchIntent: async (intent, { limit }) => keywordMatch(intent, members, limit),
    getPublicCard: async (id) => members.find((m) => m.id === id)?.card ?? null,
    onChannelRequest: async () => 'pending',
    onMessage: async ({ memberId, message }) => console.log(`to ${memberId}: ${message.text}`),
  },
});

http.createServer(node.handler).listen(8080);
```

Local API used by your app on behalf of your members:

| Method | Purpose |
|---|---|
| `hello(peer)` | Peer with another node |
| `submitIntent(peer, memberId, draft)` / `broadcastIntent(memberId, draft)` | Send a need to one / all peers |
| `withdrawIntent(peer, intentId)` | Withdraw a need |
| `searchDirectory(peer, query)` | Browse a peer's opt-in cards |
| `openChannel(memberId, handle, opener)` | Contact a remote member |
| `respondToChannel(channelId, memberId, 'open' \| 'declined')` | Host member decides |
| `sendMessage(channelId, memberId, text)` | Send (replying to a pending request accepts it) |
| `closeChannel(channelId, memberId)` | Close |
| `channels(memberId)` / `messages(channelId, memberId)` | List conversations or read one as its member |
| `sendFeedback(peer, events)` · `peerStats()` | Feedback and per-peer reply rates |

## Production notes

- Inject the authenticated member id from your backend. Recheck blocks in `canContact`. Separate discovery and directory consent. Remove withdrawn or expired broadcasts from your feed.
- Supply a unique `requestId` on the first introduction call and `messageId` on the first message call. Reuse the original id and content after a lost receipt. Both the local API and MCP tools accept these ids.
- Before upgrading a custom store, persist negotiated profiles and withdrawal markers, and return only newly inserted events from `addFeedback`. The [integration guide](../../docs/integration-guide.md#6-storage) covers retention and delivery.
- The MCP server uses a fictional identity. Enforce approval of the recipient and message in your application. The agent's description alone cannot verify a person's consent.

- Persist the signing key (`exportPrivateKeyPem`) and the handle secret privately. Use `additionalKeys` for public verification keys during rotation.
- Replace `MemoryStore` with a database-backed `AinpStore`, and the in-process `NonceCache` / `RateLimiter` with shared ones (e.g. Redis) when running several instances.
- Never set `allowInsecureLocalhost` in production.
