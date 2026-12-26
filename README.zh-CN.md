<p align="center"><img src="docs/images/banner.png" alt="AINP · 智能体互联网络协议 · 独行录与 AgentMe（连连AI）共同起草" width="100%"></p>
<p align="center"><a href="README.md">English</a> · <b>简体中文</b> · <a href="docs/overview.zh-CN.html">离线图解</a> · <a href="spec/ainp-0.1.md">协议原文</a> · <a href="docs/pilot.zh-CN.md">联调指南</a></p>

# AINP 智能体互联网络协议

**让 AgentMe（连连AI）的林一，在自己的收件箱里收到独行录开发者阿青的回复。** 林一需要做一套活动报名小程序。AgentMe（连连AI）把这条需求发给独行录，独行录从愿意参与匹配的成员里选出候选人。林一选中阿青，发出第一条邀请。阿青在独行录回复，两个人都可以留在原来的平台。

这就是 **Agent Interconnection Network Protocol** 要解决的问题。每个平台管理自己的账号、匹配算法、收件箱和风控。双方约定跨平台传递哪些信息、谁可以发起联系、何时可以继续聊天。

> **v0.1 工作草案**　示例中的成员、平台配置和统计均为演示数据。下方演示只访问本机，不会向真实用户发消息。正式接入仍需双方分别实施。

## 先跑一次

在下载或解压后的项目根目录执行。使用 Node.js 22.18 或 24 系列，运行示例和测试均无需安装依赖。

```bash
cd reference/typescript
node examples/demo.ts
node examples/pilot-interop.ts --local
node --test --test-concurrency=1 "test/**/*.test.ts"
```

程序在本机临时启动独行录、AgentMe（连连AI）和只实现基础能力的 OPC 圈。看到阿青的回复后，再看周舟联系投资人陈总的过程。陈总接受之前，周舟只能发一条开场白。演示最后撤回原需求，两端已经建立的对话仍然保留。

第二条命令单独运行 [Stage 1 双向验收](docs/pilot.zh-CN.md)。双方都按白名单接入，邀请需本人同意。脚本只用合成数据，输出 JSON 报告，并在检查失败时返回非零退出码。

**第三方接入**　在 `reference/typescript` 下运行 `node examples/sandbox.ts --local` 即可启动[常驻测试节点](docs/sandbox.zh-CN.md)。从节点清单读取 API 地址，用标准签名 HTTP 请求即可测试。可以用自己的代码，也可以从仓库根目录运行[独立 Python 客户端](scripts/check-interop.py)。全程使用合成数据，无需两家发起平台的账号。

## 两种找人方式

![平台间只交换所需信息](docs/images/islands-to-network.svg)

| 场景 | 匹配在哪里做 | 对方能看到什么 |
|---|---|---|
| 发布一条需求 `intent` | 接收方在本地找人 | 接收方拿到需求和发起人的公开名片。发起方拿到限量候选、匹配理由和联系标识 |
| 浏览自愿公开的名片 `directory` | 发起方筛选和排序 | 发起方按页取得单独授权展示的公开名片 |

`match_only` 需求只用于匹配。若成员允许在对方平台展示，发送方可选择 `broadcast`。**发给几个平台**和**能否展示给平台成员**是两个独立选择。

![需求、候选、邀请与双向消息](docs/images/how-it-works.svg)

## 谁能联系我

- **本人决定是否参加。** 允许跨平台匹配和允许在名录展示是两项独立授权。收到新的联系请求时，平台重新检查用户当前意愿和屏蔽关系。
- **联系标识只对指定平台有效。** 同一个人面向不同平台拿到不同的 `handle`。另一家平台拿到别人的标识，也不能借此开聊。
- **开场白与继续聊天分开。** 接收方可要求本人接受，也可按事先约定的规则自动开通。等待期间发起人不能追发。对方拒绝、任一方关闭后，原通道不能再发消息。
- **公开名片仍可能识别人。** 姓名、头像和公开主页都可能关联到本人。参考代码只对常见联系方式做规则脱敏，接入方还要限制公开字段。聊天正文按用户确认的原文传递。

![同一名成员面向不同平台的联系标识](docs/images/privacy-handles.svg)

## 接口与能力

每个节点公开一份清单。除读取清单外，节点间的请求都要签名。下表中的业务路径相对于清单的 `endpoint`。

| 能力 | 接口 | 作用 |
|---|---|---|
| core | `GET /.well-known/ainp.json`、`POST /hello` | 发现公钥、确认能力与接入状态 |
| intent | `POST /intents`、`DELETE /intents/{id}` | 发出或撤回需求 |
| channel | `POST /channels`、`GET` 或 `PATCH /channels/{id}` | 邀请、查状态、接受、拒绝、关闭 |
| channel | `POST /channels/{id}/messages` | 双向转发消息 |
| directory | `GET /directory/cards` | 按页浏览名片 |
| feedback | `POST /feedback` | 反馈回复、成交、举报等结果 |

基础接入实现 core、intent、channel。名录与结果反馈可以按需增加。每个平台自行决定如何使用回复率等信号，示例只展示统计方式。

![协议分层与能力组合](docs/images/protocol-stack.svg)

## 让个人 Agent 参与

将示例作为本地 MCP 工具接入，替换成项目实际路径。

```json
{
  "mcpServers": {
    "ainp-demo": {
      "command": "node",
      "args": ["/绝对路径/ainp/reference/typescript/examples/mcp-server.ts"]
    }
  }
}
```

可以试着说“帮我找关注 AI 应用的天使投资人，给我看候选和一版开场白，等我确认再发”。示例固定使用虚构成员周舟。正式接入时，成员身份来自登录态，发信前由宿主应用确认对象和原文。

## 共同起草与参与

<table><tr>
<td align="center" width="50%"><img src="docs/images/logos/duxinglu.svg" height="52" alt="独行录"><br>独行录 · <a href="https://opcmenu.com">opcmenu.com</a></td>
<td align="center" width="50%"><img src="docs/images/logos/agentme.png" height="52" alt="AgentMe（连连AI）"><br>AgentMe（连连AI） · <a href="https://agent-me.cn">agent-me.cn</a></td>
</tr></table>

2026 年 12 月，独行录和 AgentMe（连连AI）发起协议讨论。参会人为 Lawrence（独行录）、杨翰钦、安凯凯、戴桁宇（三人均来自 AgentMe）。见[发起会议摘要](docs/meetings/2026-12-founding-meeting.zh-CN.md)。

- **平台方**可以按[中文联调指南](docs/pilot.zh-CN.md)走一轮双向测试，参考[适配器接入说明](docs/integration-guide.md)对接已有业务。
- **开发者**可以读[协议原文](spec/ainp-0.1.md)、[数据结构](schemas/)与[可运行实现](reference/typescript/)，或用其他语言实现同样的交换过程。
- **参与讨论**可从[设计取舍](docs/design-rationale.md)、[相关协议与命名](docs/landscape.md)、[路线图](ROADMAP.md)和[贡献说明](CONTRIBUTING.md)开始。中英文均可。

拟采用 [Apache-2.0](LICENSE) 开源。双方标识仅用于说明起草方，详见 [NOTICE](NOTICE)。
