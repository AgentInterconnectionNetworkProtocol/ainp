# Governance proposal

This working draft proposes rules for review by the participating platforms. Maintainer appointments and repository permissions are pending.

AINP is an open, vendor-neutral protocol. This document describes how it is maintained during the 0.x (working draft) phase. It will be revisited before 1.0.

## Principles

1. **Neutral.** The protocol belongs to its community, not to any platform. No implementer — including the founding drafters — has special rights in the protocol.
2. **Open.** Use public GitHub issues and pull requests for technical decisions once the project is published. Handle private reports separately.
3. **Running code.** Normative changes should come with a reference implementation change and tests.
4. **Backwards compatible by default.** Within a MAJOR version, changes are additive. While MAJOR is 0, breaking changes are allowed but must be called out in the change log.

## Roles

| Role | Who | Responsibilities |
|---|---|---|
| **Contributor** | Anyone | Issues, pull requests, reviews, implementations |
| **Node operator** | Platforms running AINP in production | May opt into a future node directory and contribute interoperability feedback |
| **Maintainer** | Initially the founding drafters; then elected by maintainers | Review and merge, run releases, steward the registries |
| **Editor** | Appointed by maintainers per spec version | Keep the specification coherent and readable |

### Founding drafters

AINP was drafted by **[独行录](https://opcmenu.com)** and **[AgentMe (连连AI)](https://agent-me.cn)**. Founding meeting participants: Lawrence (独行录), 杨翰钦, 安凯凯 and 戴桁宇 from AgentMe (连连AI). The proposed first maintainers are representatives of both drafting teams.

### Becoming a maintainer

Sustained, high-quality contributions (spec, implementations, reviews) or operating a production node. Any maintainer may nominate; accepted by lazy consensus of maintainers. The goal is that no single organization holds a majority of maintainers once there are three or more organizations operating nodes.

## Decision making

- **Editorial changes** (typos, clarifications that do not change behaviour): one maintainer approval.
- **Registry additions** (intent types, roles, error codes, feedback events): one maintainer approval, open for at least 3 days.
- **Normative changes** ("RFC" pull requests labelled `rfc`): describe motivation, the change, compatibility impact and reference implementation impact. Open for at least 7 days; accepted by **lazy consensus** of maintainers (no unresolved objection). If consensus fails, maintainers vote; a simple majority of maintainers from *distinct organizations* decides.
- **Releases** (`v0.2`, …): tagged by maintainers; the change log lists all normative changes.

## Trademarks and naming

"AINP" and "Agent Interconnection Network Protocol" are used descriptively for the protocol. Implementations may say "AINP-compatible" or "AINP Basic / Full conformant" when they meet the requirements in §15 and document their test results. No independent certification programme is available in this draft.

## Code of conduct

All participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
