# 独行录 × AgentMe（连连AI）　首轮联调指南

**首轮目标**　AgentMe（连连AI）的成员发一条需求，独行录的成员在自己的收件箱收到邀请并回复。双方交换角色后，用相同流程再验收一次。反向浏览名录和跨平台反馈属于可选项。

本页是一份试点建议。代码使用虚构成员和回环地址，不能据此认定两个线上平台已经接通。字段、路由和错误码以 [AINP 0.1 规范](../spec/ainp-0.1.md) 为准。

如果你正在接入其他平台，或希望让合作方独立调试，请直接用[通用测试节点与第三方接入指南](sandbox.zh-CN.md)。下面的字段映射和试点角色仅用于演示。每个平台自行选择数据结构和匹配方式。

## 先看一次完整演示

在项目根目录执行以下命令。使用 Node.js 22.18 或 24 系列。

```bash
cd reference/typescript
node examples/demo.ts
```

| 本机节点 | 端口 | 本次扮演的角色 |
|---|---|---|
| AgentMe（连连AI） | 7102 | 林一发出需求。陈总作为另一场对话的接收人，先看邀请再决定是否接受 |
| 独行录 | 7101 | 在同意参与匹配的成员中找到阿青。该示例采用自动开通策略 |
| OPC 圈 | 7103 | 只实现基础能力，演示可选能力缺失和跨节点标识隔离 |

![AgentMe（连连AI）向独行录请求小程序开发者](images/how-it-works.svg)

## 双方分别要做什么

| 业务动作 | 发起平台 | 接收平台 |
|---|---|---|
| 握手 | 从合作方提供的节点地址获取清单，签名调用 `POST /hello` | 用发送方清单验签，按准入规则返回 `accepted`、`pending` 或 `rejected` |
| 发需求 | 展示去向、公开名片、标题、详情和可见范围，得到用户同意后发送 | 在本地已授权成员中匹配。仅 `broadcast` 可以出现在外部需求列表 |
| 返回候选 | 标明候选来源，按本地规则排序 | 返回允许公开的名片、仅对本平台伙伴有效的标识、相关度和理由 |
| 发起邀请 | 用户选人并确认开场白。保存本次 `requestId` 以便重试 | 再检查授权与拉黑状态，生成通道，投递一次邀请 |
| 回复 | 收到接受通知后才允许继续发言。首次发消息前保存 `messageId`，超时后沿用原值 | 可明确接受或拒绝。首次有效回复先同步接受，再投递正文 |
| 撤回与关闭 | 向每个尝试投递的节点分别撤回，包括没收到回执的节点 | 下架对应需求，记录撤回标记，保留已建立的聊天。关闭聊天需单独操作 |

**两种权限分别开关。** 参与需求匹配，不代表同意进入名录。名录展示，不代表可以绕过收件人的同意直接追发消息。试点建议双方使用节点白名单和本人接受模式。

## 从平台现有模型接入

独行录侧可以按下表映射。示例适配器位于 [demo-platform.ts](../reference/typescript/examples/demo-platform.ts)，把内存数据替换为平台业务服务即可。跨平台匹配前应排除未授权成员、已退出成员和不可联系的占位账号。

| 独行录已有概念 | 对应 AINP 字段或动作 | 接入注意事项 |
|---|---|---|
| 名片中的昵称、角色、城市、`canOffer` | `displayName`、`roles`、`location.city`、`canOffer` | 只投影获准公开的字段。不要整份转发本人名片或私有链接 |
| `EXPERIENCE`、`QA`、`RESOURCE`、`COLLAB` | `service`、`question`、`resource`、`collaboration` | 产品体验类需求可在详情中保留原始语义 |
| `FINANCING`、`CHAT`、`GIG`、`OTHER` | `financing`、`chat`、`talent`、`other` | 发出前检查需求在架状态、作者权限和剩余有效期 |
| `contact_need`、本地会话、`send_message` | `openChannel`、通道映射、`sendMessage` | 本地会话与网络通道分别保存。开场白只投递一次，避免本地自动问候重复发送 |
| 开聊限额与操作建议 | `quota_exceeded`、`retryAfter`、`exits` | 到达额度时展示可行的下一步，保留草稿，不自动重复扣费或发信 |

AgentMe（连连AI）拟用 `https://agent-me.cn` 作为节点标识。接入时需在根域转发 `/.well-known/ainp.json`，API 示例为 `https://agent-me.cn/api/ainp/v1`。现有 `https://agent-me.cn/mcp` 面向个人 Agent。下表描述试点的字段映射，联调脚本只使用合成数据。

| 本地表 | 允许跨平台的内容与限制 |
|---|---|
| `users`、`user_card_profiles` | 按 `users.id = user_id` 关联。本人同意后，`display_name`、公开的 `avatar_url`、`bio` 转为展示名、头像、简介，`identity_text`、`city`、`tags_json`、`professions_json` 对应 `headline`、`location.city`、`tags`、`roles`。`offers_json`、`looking_json` 只取公开且启用匹配的 `text` 作为 `canOffer`、`seeking` |
| `posts`、`matching_supply_demand_items` | 按帖子和作者关联，检查已发布、未折叠、供需条目公开有效且方向为 `need`。本人确认目标节点、标题、需求文本、类型及可见范围，默认 `match_only` |
| `negotiations` | 另存 `(host, channel.id)` 与本地会话的映射。远端标识先映射为本地参与人，不能直接填入用户外键。通道状态与成交确认分开保存 |
| `negotiation_messages` | 按 `(negotiation_id, sender_id, client_message_id)` 去重。明确本地发送人，将协议消息 ID 映射为 64 个字符的稳定摘要。本人逐条确认后才发出消息，私聊、定向可见及已撤回消息不转发 |

`contacts_json`、`phone`、`email`、`ai_answer`、`agent_memory_documents`、`agent_memories` 留在本地。个人 Agent 可在本地评分，不能把私有内容写入匹配理由、外发消息或报告。

## Stage 1　AINP Basic 基础验收

按 [Roadmap Phase 1](../ROADMAP.md) 配置 `profiles: ['core', 'intent', 'channel']`。双方采用 `allowlist` 与 `member_consent`。三节点演示另外启用了可选能力，独行录演示节点也使用了自动接受。

### 本机双向验收

从仓库根目录运行以下命令。`--local` 会忽略已有远端配置，脚本只监听 `127.0.0.1` 的临时端口，退出时关闭所有监听。未设置节点地址时直接运行 `npm run --silent pilot` 也会进入本机模式。

```bash
cd reference/typescript
npm run --silent pilot -- --local
```

[AgentMe 适配器](../reference/typescript/examples/pilot/agentme.ts)用内存模拟数据库的相关列和唯一索引。[独行录模拟端](../reference/typescript/examples/pilot/fixtures.ts)使用公开名片结构和关键词匹配。另起一个对照节点检查未准入时的拒绝响应，以及准入后能否复用其他节点的联系标识。脚本不连接真实平台、数据库或模型。

JSON 报告中 `mode=local` 表示本机模拟，`checks` 逐项记录结果，`metrics` 给出两端计数。每个方向安排一场正常回复、一场拒绝和一场接受与关闭交叉的会话，因此预期是三场中一场收到回复。候选数累计每次提交返回的人次，包括更新同一条需求的结果。`privateMarkerHits` 检查的是合成样本中预埋的私有字段与值，不能据此推断所有自由文本都不会泄露。失败时 `ok=false` 且进程返回非零退出码。

每一项都要看收件箱和发送方的实际结果。邀请被服务接收、写入收件箱、送达设备和用户已读是四个不同状态。v0.1 的 `202` 只说明对方节点接受了消息。

| 场景 | 应观察到的结果 |
|---|---|
| 握手与准入 | 双方均为 `accepted` 并协商出三项基础能力。未批准节点发需求返回 `peer_not_allowed`，接收方不向它获取清单 |
| 匹配与展示 | 仅 `broadcast` 可展示。改回 `match_only` 后，旧版广播不能恢复展示。撤回或到期后动态消失 |
| 撤回与乱序 | 先撤回再收到同一需求的旧请求，返回 `409 conflict`，已建立的会话仍可用。重复撤回返回 `deleted: false` |
| 授权和屏蔽 | 不匹配未授权成员。退出发现或拉黑后，旧标识不能开启新邀请 |
| 同意与拒绝 | 等待时不能追发。空白回复不触发接受。接受后双向可聊，拒绝或关闭后不能再发。接受回执迟于关闭到达时，两端均为 `closed` |
| 重复提交与暂时失败 | 丢回执后用同一 `requestId` 或 `messageId` 和原文重试。收件箱中每条只出现一次，回复率只记一次 |
| 隔离与降级 | 第三个节点无法复用别人的联系标识。MCP 隐藏名录工具，直接调用返回 `unsupported_profile` 并提示使用 `ainp_find_people` |
| 本地统计 | 记录候选数、发起通道数、收到回复的通道数和本地确认的成交数。回复率为收到回复的通道数除以发起通道数，无样本时显示暂无数据 |

### 远端测试节点的基础互通

使用本节的主动检查时，双方只需先交换专用测试节点的 HTTPS 源站，确认只使用合成测试成员。按双方各自的准入策略授权。本方应将测试根域的 `/.well-known/ainp.json` 与 `AINP_ENDPOINT` 对应的 API 路径原样转发至 `127.0.0.1:7102`。保留 HTTP 方法、路径、查询串、签名头和正文，禁用重定向与清单缓存。主动检查会暂时占用本地监听端口，请与常驻沙箱分开配置节点和端口。

以下变量仅作示例，`.example` 需换为双方约定的测试地址。主动检查每次选取一个 `AINP_PEER_URL`。脚本从对端清单读取 API 地址，并在该次运行中固定它。支持跨域、非默认路径和同一网关上的不同 API 前缀。可选的 `AINP_PEER_ENDPOINT` 用于核对事先约定的地址。

如设置 `AINP_ALLOWLIST` 或 `AINP_ALLOWLIST_FILE`，本次目标必须在名单内。两者只能设置一个，空名单拒绝所有目标。`AINP_BLOCKED_HOSTS` 按主机名精确排除正式服务，请按实际环境填全。部署时仍须限制网络出口。

```bash
# 在 reference/typescript 下运行。用子 shell 避免配置影响后面的本地命令。
(
  export AINP_NODE_URL=https://home.example
  export AINP_ENDPOINT=https://home.example/api/ainp/v1
  export AINP_PEER_URL=https://partner.example
  export AINP_ALLOWLIST=https://partner.example
  export AINP_BLOCKED_HOSTS=production.example,api.production.example
  export AINP_PORT=7102
  export AINP_KEY_ID=pilot-1
  export AINP_KEY_FILE="$HOME/.config/ainp/pilot-ed25519.pem"
  # AINP_HANDLE_SECRET 由测试环境注入，独立随机值，至少 32 个字符。
  npm run --silent pilot
)
```

`AINP_KEY_FILE` 指向仓库外的 Ed25519 私钥文件（PKCS#8 PEM），仅运行账号可读。复跑时保持签名密钥和用于生成联系标识的 `AINP_HANDLE_SECRET` 稳定。不要把私钥或环境变量的值写进报告。

`mode=remote` 依次检查本方公开清单与签名密钥、对端清单、签名握手、一次合成匹配和撤回。`peer` 记录对端的准入、邀请策略及实际协商出的能力。对端可选择 `open` 或 `allowlist`，也可以选择 `auto` 或 `member_consent`。握手待审批或缺少 Basic 能力时停止。请求为 `match_only`，有效期一小时，最多返回一个候选，空集合也符合协议。即使提交回执丢失也会尝试撤回。正常撤回后验证重复撤回返回 `deleted: false`。临时故障时最多再撤回一次，首次失败仍会记录。若报告出现 `cleanupIntentId`，应由双方用该合成 ID 核实下架情况。

远端模式不会发起邀请、代替成员接受、发送聊天消息或调用可选能力。`bilateral_channels` 标记为 `skip`。远端基础检查成功后，双方仍需用独立测试账号按上表验收收件箱、并发和授权。清单和握手失败时不会提交需求。

## Stage 2　可选能力验收

双方分别选择是否启用 `directory` 和 `feedback`。变更后重新握手，只对双方协商成功的能力验收。两项可独立启用。

| 能力 | 场景与验收结果 |
|---|---|
| `directory` | 独行录成员反向浏览 AgentMe（连连AI）的自愿公开名录。仅同意匹配的成员不会出现在名录中。邀约仍需本人接受，名录关闭后重新握手应停止展示相应入口 |
| `feedback` | 重试含成交和举报的同一批事件。每次回执都确认提交总条数，接收方仅入库、通知和统计一次。旧客户端无 `id` 时按 [§10.1](../spec/ainp-0.1.md#101-sending-feedback) 的字段组合去重 |

## 给实现方的检查入口

- [签名对照样例](../spec/vectors/hello.json)包含中文请求体、摘要、签名串、公钥及签名，可用于其他语言的离线验签。使用原始字节，避免重新排版 JSON。
- [数据结构和示例校验](../spec/README.md)覆盖规范示例与本机 HTTP 交换。示例输出只适用于演示数据，实际业务日志应避免记录消息正文和个人资料。
- [适配器接口](../reference/typescript/src/node/adapter.ts)定义平台要提供的能力。[存储接口](../reference/typescript/src/node/store.ts)定义跨平台标识、通道和消息如何保存。
- [测试目录](../reference/typescript/test/)中的用例可以按同样的业务动线移植到其他语言。
- 上线前需分别完成密钥托管、持久化、收件箱幂等、内容审核、举报处理与数据保留策略。若停止试点，先停发新需求和邀请，撤回仍在展示的需求，再按双方约定处理存量会话。
