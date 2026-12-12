# Design decisions

The [founding discussion](meetings/2026-12-founding-meeting.zh-CN.md) started with a concrete question. If two communities can share a login, can a member of one actually find and contact a member of the other? The group wanted that second outcome.

## Send a need to the platform that can match it

In the default flow a community sends a specific request. Its partner returns a bounded list of candidates who opted into matching. The partner operates its own recommender, so it can take account of availability, language, trust and local context without exporting its membership database.

Some communities organise discovery around profiles. For these, the optional directory provides paginated public cards with a separate opt-in. Browsing a directory can reveal more information than matching one need. Operators should restrict access and monitor collection.

## Give the recipient control

A platform issues a different contact handle to each partner. The partner can use that handle to request a conversation. The recipient’s platform checks current eligibility and blocks, then delivers an introduction. In consent mode further messages have to wait. The recipient can decline, or accept by replying. Either side can close the channel.

Both participants keep using their own inbox. Each server can call the other over HTTPS, so neither platform has to maintain a permanent connection between individual users. Each server can see the text it relays. Members should know which platforms are involved.

## Keep a small shared interface

A new community can begin with discovery, signed peering, need matching and channels. Directory and feedback are independent capabilities. Missing profiles have an explicit error so the caller can offer a supported alternative.

A personal agent calls its own home platform with the member’s permissions. The platform holds its signing keys and enforces contact rules. Errors can include suggested next steps, such as waiting for consent. The application remains responsible for verifying those suggestions and confirming outbound messages.

## Let each operator decide how to rank

The demo counts a channel once when the first remote reply arrives. Operators can consider reply rate alongside fit, reports and sample size. A single successful introduction says very little about the next one. The wire format defines no global score.

The first pilot should measure where introductions fail, how quickly members respond and whether people can withdraw a request or stop a conversation. Those observations can inform revisions to the draft.
