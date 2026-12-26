<p align="center">
  <img src="docs/images/banner.png" alt="AINP — Agent Interconnection Network Protocol" width="100%">
</p>

<p align="center">
  <b>English</b> · <a href="README.zh-CN.md">简体中文</a>
</p>

# AINP · Agent Interconnection Network Protocol

**A member of one community can find a collaborator in another and get a reply in their own inbox.**

Lin needs a developer for event registration. Her community sends the request to a partner platform. The partner searches its own opt-in members, returns a short list and delivers Lin’s introduction to the developer she picks. Each platform keeps its accounts, ranking and inbox.

**Working draft 0.1** · [Read the specification](spec/ainp-0.1.md) · [Run the TypeScript example](reference/typescript/) · [Integration guide](docs/integration-guide.md)

The examples use fictional members and local nodes. Deployment on the two founding platforms is a [proposed pilot](docs/pilot.zh-CN.md).

<p align="center"><img src="docs/images/islands-to-network.svg" alt="From islands to a network" width="100%"></p>

## How it works

<p align="center"><img src="docs/images/how-it-works.svg" alt="How a need finds its person across platforms" width="100%"></p>

1. **Intent** — Platform A sends one member's need to Platform B (`POST /intents`).
2. **Match where the data lives** — B matches against *its own* members with *its own* algorithm.
3. **Candidates** — B returns limited public cards with **pairwise-pseudonymous handles**. No phone numbers, no WeChat IDs, no member lists.
4. **Channel** — A's member contacts a candidate; B delivers the opener and the member (or B's policy) accepts (`POST /channels`).
5. **Messages** — both platforms relay the conversation into their own inboxes (`POST /channels/{id}/messages`).

Prefer browsing people instead of posting needs? The optional **directory** profile exposes opt-in cards so the origin can match on its side. Either way, contact goes through the member's home platform.

## Who can contact whom?

Members choose separately whether to participate in matching and directory listings. An intent can be used for matching only or shown to members of the receiving platform. Sending to multiple partners does not grant permission to publish a post.

The same member gets a different handle for each partner. Only the intended peer may use a handle to request a channel. In consent mode, the first message is an invitation. Further messages wait for acceptance. Either side can close a channel.

![A handle is scoped to one partner](docs/images/privacy-handles.svg)

Public names, photos and profile links can still identify people. Use a small allowlist of public fields. The sample scrubber recognises common contact patterns and has limits. Conversation text is relayed as written.

See [related protocols and naming](docs/landscape.md) for how AINP works with MCP, A2A and ANP.

## Protocol at a glance

<p align="center"><img src="docs/images/protocol-stack.svg" alt="AINP protocol stack" width="90%"></p>

| Route | Profile | Purpose |
|---|---|---|
| `GET /.well-known/ainp.json` | core | Node manifest: endpoint, profiles, Ed25519 keys, policy |
| `POST /hello` | core | Peering handshake |
| `POST /intents` · `DELETE /intents/{id}` | intent | Send a need, get candidates · withdraw |
| `POST /channels` · `PATCH /channels/{id}` · `GET /channels/{id}` | channel | Open · accept / decline / close · read |
| `POST /channels/{id}/messages` | channel | Relay a message (both directions) |
| `GET /directory/cards` | directory | Browse opt-in cards |
| `POST /feedback` | feedback | Outcome and abuse signals |

Every request except manifest discovery is signed with the sender node's Ed25519 key over method, path, receiver, sender, timestamp, nonce and body digest. Full details: **[spec/ainp-0.1.md](spec/ainp-0.1.md)** · JSON Schemas: **[schemas/](schemas)**.

## Try it in 30 seconds

Start at the root of this checkout or extracted archive. Use [Node.js 22.18](https://nodejs.org/download/release/v22.18.0/docs/api/typescript.html) or Node.js 24. The demo and tests have **zero runtime dependencies**.

```bash
cd reference/typescript
node examples/demo.ts        # three platforms, one network
node examples/pilot-interop.ts --local  # bilateral Basic pilot, JSON report
node --test --test-concurrency=1 "test/**/*.test.ts"
```

The demo starts three local nodes, 独行录, AgentMe (连连AI) and a small OPC community. Follow both directions of the first chat, then see an investor accept a pending invitation. The run checks that an unrelated platform cannot reuse a handle and that withdrawing a need removes the post while keeping the conversation. All three listeners close when the demo ends.

The [Basic pilot](reference/typescript/README.md#stage-1-pilot) uses opt-in synthetic members, allowlisted peers and explicit invitation acceptance in both directions. It checks the inbox after lost receipts, concurrent closure, withdrawal and private-field filtering.

### Connect another implementation

Run `node examples/sandbox.ts --local` in `reference/typescript` to keep a synthetic Basic host listening on loopback. Any implementation can start from its public `/.well-known/ainp.json`. Resolve each API against the advertised `endpoint` and use the profiles returned by the handshake. The [test host guide](docs/sandbox.zh-CN.md) covers scripted recipients, callbacks, an independent Python peer and a separate HTTPS test deployment. No founding-platform account or database is required.

### Use it from your AI agent (MCP)

```json
{
  "mcpServers": {
    "ainp-demo": { "command": "node", "args": ["/absolute/path/to/ainp/reference/typescript/examples/mcp-server.ts"] }
  }
}
```

Then ask: *"Find angel investors interested in AI apps on the network and draft an intro for me."*

## Integrate your platform

```ts
// Adapter sketch, relative to reference/typescript. Supply your own services.
import http from 'node:http';
import { AinpNode } from './src/index.ts';

const node = new AinpNode({
  node: 'https://your-platform.com',
  name: 'Your Platform',
  handleSecret: process.env.AINP_HANDLE_SECRET!,
  key: loadYourEd25519Key(),
  policy: { channelAcceptance: 'member_consent' },
  adapter: {
    matchIntent: (intent, { limit }) => yourRecommender.match(intent, limit),
    getPublicCard: (memberId) => yourUsers.publicCard(memberId),     // no PII
    onChannelRequest: (e) => yourInbox.request(e),                   // 'open' | 'pending' | 'declined'
    onMessage: (e) => yourInbox.deliver(e),
  },
});
http.createServer(node.handler).listen(8080);
await node.hello('https://partner.example');
```

For a complete adapter see [DemoPlatform](reference/typescript/examples/demo-platform.ts). Integration steps are in **[docs/integration-guide.md](docs/integration-guide.md)**.

## Repository layout

```
ainp/
├── spec/                     # The protocol specification (normative)
│   └── ainp-0.1.md
├── schemas/                  # JSON Schema 2020-12 for every wire object
├── reference/
│   └── typescript/           # Reference node · zero runtime deps · Node ≥ 22.18
│       ├── src/              # protocol · crypto · transport · node · match · privacy · mcp
│       ├── examples/         # 3-platform demo, MCP server for agents
│       └── test/             # executable behaviour of the spec
├── docs/
│   ├── design-rationale.md   # why the protocol looks like this
│   ├── integration-guide.md  # how to plug in an existing platform
│   ├── landscape.md          # MCP, A2A, ANP and AINP
│   ├── meetings/             # founding meeting notes
│   └── images/               # diagrams (generated by scripts/build-images.py)
├── GOVERNANCE.md  CONTRIBUTING.md  ROADMAP.md  SECURITY.md  CHANGELOG.md
└── LICENSE (Apache-2.0)
```

## Founding drafters

AINP was initiated in December 2026 by two platforms building people-matching networks in China:

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/images/logos/duxinglu.svg" height="56" alt="独行录"><br><b>独行录 · <a href="https://opcmenu.com">opcmenu.com</a></b><br>The discovery network for one-person companies</td>
    <td align="center" width="50%"><img src="docs/images/logos/agentme.png" height="56" alt="AgentMe (连连AI)"><br><b>AgentMe (连连AI) · <a href="https://agent-me.cn">agent-me.cn</a></b><br>Connecting founders, OPCs and investors</td>
  </tr>
</table>

Founding meeting participants: **Lawrence** (独行录), **杨翰钦**, **安凯凯** and **戴桁宇** from AgentMe (连连AI). See the [meeting notes](docs/meetings/2026-12-founding-meeting.zh-CN.md).

AINP is a neutral, open protocol. The [governance proposal](GOVERNANCE.md) gives all implementers the same standing.

## Join us

- 🏘️ **Run a community, OPC network, matchmaking or talent platform?** Become one of the first nodes — open an issue titled `Node: <your platform>`.
- 🛠️ **Developer?** Port the reference implementation to Python / Go / Java, build a conformance runner, or improve the matcher.
- 📝 **Spec reviewer?** Every normative change goes through an RFC pull request — see [CONTRIBUTING.md](CONTRIBUTING.md).

The draft proposes the [Apache License 2.0](LICENSE). The platform logos are excluded as explained in [NOTICE](NOTICE).
