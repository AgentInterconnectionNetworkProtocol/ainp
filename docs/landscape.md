# Where AINP fits

A user asks a personal agent to find a developer. The agent calls its home platform through MCP. That platform asks another community for candidates through AINP. The receiving community chooses how to search its own members. If a user wants to make contact, both platforms relay the conversation to their own inboxes.

| Protocol | Participants | What crosses the boundary |
|---|---|---|
| [Model Context Protocol](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) | An application and an MCP server | Calls to tools, their inputs and results. The [stdio transport](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) is used in this demo. |
| [Agent2Agent](https://a2a-protocol.org/latest/specification/) | A client and a remote agent | Messages, tasks, artifacts and task status. An Agent Card describes the remote agent. |
| [Agent Network Protocol](https://github.com/agent-network-protocol/AgentNetworkProtocol) | Agents communicating on the web | Identity, descriptions, discovery and interaction protocols. |
| [Agent Interconnection Network Protocol](../spec/ainp-0.1.md) | Two platforms acting for their members | A need, selected public cards, a channel invitation, relayed messages and optional feedback. |

## A boundary between platforms

```mermaid
flowchart LR
  agent["Personal agent"] -->|MCP| home["Home platform"]
  home <-->|AINP| partner["Partner platform"]
  partner -->|local matching| rank["Partner recommender"]
  partner -->|invitation| person["Recipient inbox"]
```

The object of a search can be a person who has no agent at all. A platform can use a human operator, a recommender or an agent to find candidates. Its partner only needs to understand the objects defined in the negotiated profiles.

A handle is scoped to a pair of platforms. It restricts who may ask the host for a channel. Names, photos and public profile URLs can still be correlated, so platforms need consent, field minimisation and abuse controls.

## Naming

In this repository **AINP** means **Agent Interconnection Network Protocol**. A separate [2025 Internet-Draft](https://datatracker.ietf.org/doc/html/draft-ainp-protocol-00) uses the same initials for *AI-Native Network Protocol*. The drafts have different authors, wire formats and goals. Include the full project name and a link to this specification in integration proposals.

This comparison is informative. Contributions that show interoperable examples or clarify overlaps are welcome.
