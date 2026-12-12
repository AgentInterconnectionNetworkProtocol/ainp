# Specification

| Version | Status | Document |
|---|---|---|
| **0.1** | Working draft | [ainp-0.1.md](ainp-0.1.md) |

The specification is the normative definition of AINP. When the specification and the reference implementation disagree, the specification wins — please file an issue.

Machine-readable definitions of every wire object live in [`../schemas`](../schemas) (JSON Schema 2020-12).

## Reading order

1. §1–§4 — motivation, terminology, principles, profiles
2. §5 — core: manifest, request signing, peering, errors
3. §6 — data model: handle, card, intent, candidate, channel, message
4. §7–§10 — the profiles you choose to implement
5. §11–§13 — agents, privacy, security
6. Appendix A — a complete example exchange

## Check the schemas and examples

From the repository root, use Python 3.9+ in a development environment.

```sh
python3 -m pip install 'jsonschema[format-nongpl]>=4.18,<5'
python3 scripts/check-schemas.py
```

The checker validates the Draft 2020-12 schemas, resolves references from the local checkout and checks all JSON and HTTP body examples in the draft. It also checks that invalid payloads are rejected. The check works offline after installation.

Use a standalone schema for a data model, or select an API payload with a reference such as `api.schema.json#/$defs/OpenChannelRequest`. The `api` and `common` files are collections of definitions. The root of either collection alone does not constrain a payload. The draft uses the reserved `https://ainp.example/schemas/` namespace for schema identifiers. Register each file under its own `$id` in an offline registry to resolve relative references. Do not fetch schema identifiers over the network. Enable URI and date-time format checks.

When adding a JSON or HTTP code block, put `<!-- schema: OpenChannelRequest -->` or the corresponding definition name immediately before the opening fence. For standalone schemas, use the basename, e.g. `<!-- schema: card -->`. The HTTP examples exercise the JSON bodies. Signature handling, freshness, consent and state transitions are covered separately in the [reference tests](../reference/typescript/test).

## Validate real HTTP bodies

Run three local demo nodes to capture a two-way exchange, including a rejected message during consent. The example only uses fictional members. It writes JSON Lines to stdout and stops the nodes on exit. From the project root, in the development environment above, run

```sh
node reference/typescript/examples/wire.ts > /tmp/ainp-demo.jsonl
python3 scripts/check-schemas.py /tmp/ainp-demo.jsonl
```

Each line contains an HTTP method and route, a schema name and a body. Every API definition must appear at least once. Do not capture production messages or keys this way.
