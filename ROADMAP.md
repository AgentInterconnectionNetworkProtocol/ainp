# Roadmap

## Phase 0 — Publish (now)
- [x] v0.1 working draft, JSON Schemas, TypeScript reference implementation
- [ ] Neutral GitHub organization; founding drafters as maintainers
- [ ] Announce; open "Node: <platform>" issues for early adopters

## Phase 1 — Pilot between 独行录 and AgentMe (连连AI)
- [ ] Production nodes on both platforms (AINP Basic), allowlist peering
- [ ] "External needs" feed and cross-platform chat in both apps
- [ ] Measure: candidates returned, channels opened, reply rate, deals
- [ ] Feed lessons back into v0.2

## Phase 2 — Open the network
- [ ] Onboard OPC communities and other matching platforms
- [ ] Conformance runner (`npx ainp-conformance https://your-node`) and AINP Basic / Full badges
- [ ] `NODES.md` public list of operating nodes
- [ ] Python and Go reference implementations
- [ ] Postgres store example

## Candidate features for v0.2+
- Async intent results (`202 Accepted` + callback) for slow matchers (human matchmakers, batch rankers)
- Attachments and rich messages in channels; read receipts
- Member-initiated contact exchange (structured, consent-based)
- Channel transfer to A2A tasks between consenting members' agents
- Peer discovery (optional, signed node lists) on top of bilateral `hello`
- Privacy-preserving matching (e.g. encrypted intent fields)

## Open questions
- **Name.** "AINP" collides with an unrelated [individual Internet-Draft on the AI-Native Network Protocol](https://datatracker.ietf.org/doc/html/draft-ainp-protocol-00). Keep, or choose a more distinctive name before wider promotion?
- Should `channelAcceptance: auto` require a per-origin daily cap in the spec?
- Should directory paging have a normative daily cap?
