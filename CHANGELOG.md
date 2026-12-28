# Changelog

All notable changes to the AINP specification and the reference implementation.

## Unreleased — v0.1 draft corrections

- Keep withdrawals effective across delayed deliveries and prevent late acceptance receipts from reopening closed channels.
- Support optional feedback event ids, deduplication of legacy events and caller-supplied MCP retry ids. Receipts still acknowledge the full feedback batch.
- Enforce negotiated profiles, check allowlist admission before discovery on non-handshake requests and bound discovery and replay caches. Support overlapping verification keys during rotation.
- Custom stores must persist withdrawal markers and return only newly inserted feedback events from `addFeedback`. Host adapters receive the initial effective state after storage. See the [integration guide](docs/integration-guide.md#6-storage).
- Separate the [Basic pilot](docs/pilot.zh-CN.md) from directory and feedback checks.
- Discover peer API prefixes from manifests, support multiple admitted peers and provide a [standalone Basic sandbox](docs/sandbox.zh-CN.md) with a loopback Python interoperability check.

## [0.1.0] — 2026-12 (working draft)

### Specification
- Initial working draft: `core`, `intent`, `channel`, `directory` and `feedback` profiles.
- Ed25519 request signing bound to receiver node id, timestamp and nonce.
- Pairwise member handles and a limited public card projection.
- Error bodies with `retryable` and agent-oriented `exits`.
- MCP agent binding (recommended tool names).
- JSON Schemas for all wire objects.

### Reference implementation (TypeScript)
- Zero-dependency node (`AinpNode`) with in-memory store, keyword matcher, rate limiter and PII scrubber.
- Three-platform demo and an MCP stdio bridge for personal agents.
- Coverage for signatures, replay, handles, channel lifecycle, idempotency, profiles, peering and rate limits.
- Member-scoped channel access, explicit opt-ins, withdrawal hooks, and retryable inbox delivery.
- Offline schema checks for draft examples and locally captured exchanges.
