# Security policy

## Reporting a vulnerability

Please **do not** open a public issue for security problems in the specification or the reference implementation.

Use the repository’s private reporting form when enabled, or contact the maintainer who shared this draft privately. Include the affected version and a minimal reproduction using fictional data. Omit member identifiers, personal messages and keys.

## Scope

- The AINP specification (e.g. signature scheme weaknesses, privacy leaks by design, replay or spoofing vectors).
- The reference implementation under `reference/`.

Issues in a specific platform's production node should be reported to that platform's operator (see the `contact` field of its `/.well-known/ainp.json`).

## Operator checklist

- Keep the node signing key and handle secret out of source control (`*.pem`, `.env*` are git-ignored here).
- Serve the manifest over HTTPS only; never enable `allowInsecureLocalhost` in production.
- Rate-limit per peer, cap request sizes, and keep outbound timeouts short.
- Restrict manifest and endpoint fetches to approved destinations at the egress layer. A protocol signature does not independently authorise network access. The demo's HTTPS checks do not replace DNS and network policy.
- Keep demo identities, in-memory storage and permissive peering out of production. Use durable delivery, shared replay state and rate limits, and an approved key rollover process.
- Review `report.spam` / `report.abuse` feedback and de-peer abusive nodes.
