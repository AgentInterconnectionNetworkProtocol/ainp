# Contributing to AINP

Thank you for helping connect the islands! 欢迎参与，中文、英文 issue 和 PR 都可以。

## Ways to contribute

- **Operate a node.** Integrate your platform (see [docs/integration-guide.md](docs/integration-guide.md)) and open an issue titled `Node: <platform>` so we can peer and list you.
- **Review the spec.** Questions and ambiguities are bugs — please file them.
- **Implement.** Ports of the reference implementation (Python, Go, Java, Rust, PHP…) live under `reference/<language>/`.
- **Tooling.** A conformance runner, a manifest validator, a peering dashboard.
- **Docs.** Translations, tutorials, the protocol survey (`docs/survey/`).

## Pull request types

| Type | Label | Requirements |
|---|---|---|
| Editorial | `editorial` | Does not change behaviour |
| Registry | `registry` | Adds intent types, roles, error codes or feedback events (spec §14) |
| Normative ("RFC") | `rfc` | Motivation · exact spec diff · compatibility impact · reference implementation + tests |
| Implementation | `impl` | Tests pass; no new runtime dependencies in `reference/typescript` without discussion |

See [GOVERNANCE.md](GOVERNANCE.md) for how decisions are made.

## Development

```bash
cd reference/typescript
node examples/demo.ts
npm test
npm ci && npm run typecheck   # type check (dev dependencies only)
```

- Node.js ≥ 22.18. Sources are TypeScript run natively via type stripping, so only erasable syntax is allowed (no `enum`, no parameter properties, no namespaces).
- Keep the reference implementation dependency-free at runtime and readable — it is documentation as much as code.
- Check [schemas and examples](spec/README.md#check-the-schemas-and-examples) when changing wire data.
- Regenerate the diagrams from the root with `python3 scripts/build-images.py` (Chrome or Chromium). Set `AINP_PREVIEW_DIR` to render all six PNG previews outside the repository.

## Commit messages

Use a short imperative subject with an optional scope, e.g. `spec(channel): clarify implicit acceptance`, `impl: add Postgres store example`.

## Licensing

By contributing you agree that your contributions are licensed under the [Apache License 2.0](LICENSE). Add yourself to the `NOTICE` file in your first substantial contribution if you wish.
