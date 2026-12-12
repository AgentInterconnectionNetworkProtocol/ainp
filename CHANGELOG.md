# Changelog

All notable changes to the AINP specification and the reference implementation.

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
