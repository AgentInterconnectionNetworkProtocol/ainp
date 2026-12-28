# AINP Basic 测试节点与第三方接入

对接方只需约定**测试节点的 HTTPS 源站**和准入方式。每家平台各自实现名片投影、匹配、授权和收件箱。双方用签名 HTTP 请求交换信息。运行沙箱无需业务账号、数据库、模型或任一发起平台的 SDK。

这里的测试成员、标签和端口都是本地示例。协议约定见[规范 §4–§8](../spec/ainp-0.1.md#4-architecture-and-profiles)和 [JSON Schema](../schemas/)。所有示例域名均为占位符。

## 1. 先在本机跑一遍

从仓库根目录运行独立的 [Python 客户端](../scripts/check-interop.py)。需要 Node.js 22.18 或 24、Python 3.10 以上和 Python 的 `cryptography` 包。已安装依赖可直接执行 `python3 scripts/check-interop.py`。

```bash
uv run --with 'cryptography>=42' python scripts/check-interop.py
```

脚本启动 TypeScript 沙箱，用 Python 独立发布清单、签名、收取回调并验签，最后关闭两端。正常输出为 `ok=true`、八项检查和五个通过验签的回调。仅支持回环地址。

如果要用自己的客户端反复调试，在另一个终端单独启动服务。

```bash
cd reference/typescript
npm run --silent sandbox -- --local
```

第一行 JSON 的 `node` 是本次地址。可将它作为 Python 脚本的最后一个参数，复用该实例。默认使用临时密钥和系统分配的本地端口。可设 `AINP_PORT` 固定端口。仅本机模式允许回环 HTTP，仅监听 `127.0.0.1`。停止服务用 Ctrl+C。

## 2. 用自己的平台接入

1. 在自己的源站发布 `GET /.well-known/ainp.json`，返回 `node`、`endpoint`、`keys`、`profiles`、`policy` 等字段。确保对端能回访清单和 API。白名单模式下先交换源站，分别放行。
2. 从测试源站读取同一路径。核对清单的 `node`，读取实际 `endpoint`、公钥和策略。清单固定在源站根目录，API 前缀可能不同，也可能位于另一台主机。
3. 用本方私钥对每次请求签名。`receiver` 填对方的节点标识，签名路径为最终发送的完整路径和查询串。正文按实际发送的 UTF-8 字节计算摘要。详见[八行签名串](../spec/ainp-0.1.md#53-request-signing)和[中文验签样例](../spec/vectors/hello.json)。
4. 向 `endpoint` 追加 `/hello` 发送 `POST`。检查 `status` 和返回的 `profiles`。完整 Basic 测试需要双方协商出 `core`、`intent`、`channel`。`directory` 和 `feedback` 可独立协商。
5. 只用合成身份和合成正文。需求中携带的 `requester.handle` 由本方针对该对端生成。候选 `handle` 由对方颁发，不能拿去访问其他节点。

例如节点标识为 `https://sandbox.example`，清单声明 `endpoint=https://edge.example/network/v1`。握手要发往 `https://edge.example/network/v1/hello`，签名的路径为 `/network/v1/hello`，接收节点仍填 `https://sandbox.example`。

### 选择接收人

使用普通 `POST /intents`，建议 `visibility=match_only`、`maxCandidates=4`。从返回名片的 `tags` 识别成员。只想测试某个场景时，可以把对应标签放入需求的 `tags`。这些标签只控制本沙箱里的合成成员。其他实现可自行决定如何匹配。

| 测试标签 | 默认 `member_consent` 模式下的行为 | 验收结果 |
|---|---|---|
| `sandbox-accept` | 返回 `pending`，再向发起方回调 `PATCH` 接受。收到第一条正式消息后回一条固定测试消息 | 两端为 `open`，收到一条回信。再发送消息不会触发连续自动回复 |
| `sandbox-pending` | 保持待确认 | 提前追发得到 `409 channel_not_open`。发起方可发送 `PATCH` 关闭 |
| `sandbox-decline` | 返回 `pending`，再回调 `PATCH` 拒绝 | 两端为 `declined`，禁止重开 |
| `sandbox-close` | 接受后，收到第一条正式消息就回调 `PATCH` 关闭 | 两端为 `closed`，禁止重开 |
| `sandbox-empty` | 返回空候选集 | 请求成功，候选数为 0 |

启用 `AINP_CHANNEL_ACCEPTANCE=auto` 时，接受和关闭两类成员直接返回 `open`，拒绝成员直接返回 `declined`，不提供待确认成员。以上状态全是测试行为，不会形成真实成交。

### 请求、回调和重试

| 发起操作 | 结果与检查 |
|---|---|
| `POST /channels` | 首次 `201`。同一 `requestId`、收件人和正文重试得到 `200` 与原通道。先保存通道及参与人，再接收状态回调 |
| 收到 `PATCH /channels/{id}` | 验证签名及双方身份，更新状态，返回 `200` 和 `{"channel": ...}`。终态不可回退 |
| `POST /channels/{id}/messages` | 仅限已开通通道。成功返回 `202 {"accepted":true}`。同一条逻辑消息重试沿用 `message.id`，每次 HTTP 请求使用新 nonce |
| 收到 `POST /channels/{id}/messages` | 验签，按消息 ID 去重，落入本方测试收件箱后返回 `202`。不要把对端正文自动原样回传 |
| `GET /channels/{id}` | 在收到回调后核对两端状态。接受和关闭交叉时以关闭为准 |
| `DELETE /intents/{id}` | 正常撤回返回 `deleted:true`，重复撤回返回 `deleted:false`。延迟重发同一需求应收到 `409 conflict`。关闭会话要另发 `PATCH` |

沙箱会在开场白落库后异步发送决定。对端尚未存好通道或丢失回执时，最多重试两次。服务输出回调动作与状态，失败时尽可能附 HTTP 状态。请记录双方的请求方法、路径、状态码、错误码和合成业务 ID，不要把私钥、密钥环境变量、完整消息正文或真实用户资料发到群内。

### 出错时先核对什么

| 回包 | 建议处理 |
|---|---|
| `401 unauthenticated` | 检查清单公钥、时钟、nonce 和代理后的实际签名路径、原始正文 |
| `403 peer_not_allowed` | 确认双方允许的是节点源站，获准后重新握手 |
| `409 conflict` | 查原通道状态或业务 ID 用途。撤回后新需求需用新 ID |
| `409 channel_not_open` | 查询通道。等待确认期间不要追发，终态下停止发送 |
| `429 rate_limited` | 按回包的 `error.retryAfter` 等待相应秒数后再试，保留业务 ID，重新签名 |
| `501 unsupported_profile` | 检查握手响应。Basic 不需要协商 `directory` 或 `feedback` |

## 3. 部署一个独立的 HTTPS 测试节点

准备专用测试主机、DNS、证书和反向代理。用独立非特权账号运行单个进程。服务只监听回环地址。将站点根路径 `/.well-known/ainp.json` 和 API 前缀下的请求原样转发到它。代理必须保留原始路径、查询串、方法、签名头和正文。关闭重定向及缓存，设置请求体和连接上限。在网络出口限制对内网、元数据服务及生产系统的访问。

先在仓库外按测试环境的密钥管理方式生成并持久保存 Ed25519 私钥和独立的随机联系标识密钥。下列示例仅用于**首次**初始化一个空目录，重复执行会因目录已存在而停止。

```bash
(
  set -eu
  umask 077
  dir="$HOME/ainp-test"
  mkdir "$dir"
  openssl genpkey -algorithm ED25519 -out "$dir/signing.pem"
  openssl rand -hex 32 > "$dir/handles"
  printf '%s\n' 'https://partner.example' > "$dir/peers"
)
```

在 `reference/typescript` 下运行。先用约定的独立测试源站替换示例值。生成的私钥和密钥文件只允许服务账号读取。

```bash
(
  set -eu
  export AINP_NODE_URL=https://sandbox.example
  export AINP_ENDPOINT=https://sandbox.example/api/ainp/v1
  export AINP_NODE_NAME='AINP Basic sandbox'
  export AINP_PORT=7102
  export AINP_PEERING=allowlist
  export AINP_ALLOWLIST_FILE="$HOME/ainp-test/peers"
  export AINP_CHANNEL_ACCEPTANCE=member_consent
  export AINP_BLOCKED_HOSTS=production.example,api.production.example
  export AINP_KEY_ID=test-1
  export AINP_KEY_FILE="$HOME/ainp-test/signing.pem"
  export AINP_HANDLE_SECRET="$(cat "$HOME/ainp-test/handles")"
  exec node examples/sandbox.ts
)
```

- `AINP_NODE_URL` 是 HTTPS 源站。`AINP_ENDPOINT` 独立配置，省略时本端默认在源站下公布 `/ainp/v1`。调用方始终使用清单值。
- 默认只允许白名单内的节点申请握手。`AINP_ALLOWLIST` 接受以逗号或空白分隔的源站，和 `AINP_ALLOWLIST_FILE` 二选一。列表可为空，此时只开放清单。外部节点在验签前就会被拒绝，不会触发清单查询。
- 用文件时，先原子替换名单，再给 **Node 进程**发送 `SIGHUP`。新名单解析失败会保留上一版。被移除的节点再加入后须重新握手。新增合作方不需要修改源代码。
- 在隔离环境显式设置 `AINP_PEERING=open` 并去掉两种白名单设置后，任何符合协议、来源可验证且未被运营策略禁止的测试节点均可发起请求。签名和成员授权仍然生效。
- `AINP_BLOCKED_HOSTS` 精确匹配主机名，按部署环境填入所有正式站点和 API 主机名。测试工具限制外发访问，拒绝非公网目标、跳转及过大的回包。仍须在基础设施层设置出口规则。可参考 [OWASP 的出站请求防护建议](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)。
- 测试服务有进程级并发和请求频率上限。单实例内存状态只用于合成数据测试。重启后稳定的密钥仍生成相同公钥和联系标识，但握手、会话、消息、nonce 记录和撤回标记会清空。重新握手、重新匹配并使用新的业务 ID。

## 4. 对接时优先核对的行为

以下问题来自工作草案与参考实现的本地复核。请按你方实际实现逐项验证，发生差异时记录双方版本及最小复现步骤。

- 撤回和延迟重发的顺序，接受和关闭交叉后的终态，参考[需求撤回](../spec/ainp-0.1.md#72-withdraw-an-intent)和[通道状态](../spec/ainp-0.1.md#82-states)。
- 开场白和正式消息丢回执时沿用业务 ID，保持单次投递。第三方可以直接使用 HTTP，也可从 MCP 侧传入相同的重试 ID。
- 白名单先于外发清单查询生效，节点清单中的新旧公钥在有效期内可并存。未协商的能力返回 `unsupported_profile`。
- 如果启用可选反馈能力，重复批次只统计一次。Basic 联调不依赖名录或反馈功能。
