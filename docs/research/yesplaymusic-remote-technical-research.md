# YesPlayMusic-Remote 技术调研

核对日期为 2026-12-05。本文用**已确认**标记发行记录、版本源码、规范或本次实测能够支持的结论，用**建议**标记项目设计取舍，用**待验证**标记仍须在真实环境验收的事项。术语沿用[领域词汇表](../../GLOSSARY.md)。

首版以 YesPlayMusic **3.1.1** 为验收基线。建议控制服务使用官方 TypeScript MCP 客户端 **@modelcontextprotocol/client 2.4.0** 的旧协议模式，经回环地址连接播放器接口。控制服务统一读取播放状态，通过同源 HTTPS 的 HTTP API 接收操作，通过浏览器 SSE 分发状态。Windows 上由指定用户的登录任务启动控制服务。真实安装包的 MCP 握手和播放行为仍是发布验收项。[ADR 0001](../adr/0001-independent-control-service.md) · [ADR 0002](../adr/0002-centralized-playback-state-sync.md) · [ADR 0003](../adr/0003-local-https-and-browser-authorization.md) · [ADR 0004](../adr/0004-windows-portable-deployment.md)

## 1. YesPlayMusic 当前版本与播放器接口

**已确认。** 官方 GitHub Releases API 当天返回最新稳定版 `v3.1.1`，发布于 2026-12-01，包含 Windows x64、ARM64 的安装包和便携 ZIP。源码核对固定在该标签，树对应提交 `4a7ed9aa40336a7849d3d6dfb172478942b221f7`。本机运行的 Windows 程序文件报告 `ProductVersion 3.1.1+30101`。对已检查进程的 TCP 监听查询未观察到其拥有监听端口。这个结果只描述查询时点，实际安装包的配置和握手未核实。[官方发行记录](https://github.com/qier222/YesPlayMusic/releases/tag/v3.1.1) · [Latest Release API](https://api.github.com/repos/qier222/YesPlayMusic/releases/latest) · [版本源码](https://github.com/qier222/YesPlayMusic/tree/v3.1.1/lib/mcp)

| 项目 | v3.1.1 源码行为 |
| --- | --- |
| 启用与监听 | 默认关闭。启用后仅绑定 IPv4 回环地址 `127.0.0.1`，默认端口 `18888`，配置范围 `1024–65535`。首选地址 `http://127.0.0.1:18888/mcp`，使用实际配置端口。源码兼容根路径。 |
| HTTP 入口 | POST 处理 JSON-RPC 2.0，GET 建立 MCP 通知流，DELETE 结束 MCP 会话。POST 要求 `Content-Type: application/json`。 |
| MCP Token | 默认关闭。由设置流程启用时，若 Token 为空，会生成 16 个随机字节并编码为 32 位十六进制字符串。认证开启且 Token 非空时，三种 MCP 方法都检查 `Authorization: Bearer <Token>`，凭据不符返回 401。 |
| Origin | 无 Origin 或空 Origin 的本机客户端请求可进入后续检查。非空 Origin 必须是回环主机，`Origin: null` 和其他不允许的 Origin 返回 403。 |
| 健康探测 | `GET /health` 在 Origin 检查之后、Bearer 检查之前处理。它可表明监听服务响应，认证、会话和工具就绪应通过 MCP 握手及工具调用确认。 |
| 工具范围 | 默认开启延迟加载，列出可用核心及元工具。完整模式列出当前可用的实际工具。源能力和上游只读模式影响所见工具。只读模式筛除标记为修改用户数据的工具，普通播放及队列控制仍可使用。 |

[配置与默认值](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/config.dart#L6-L97) · [启动与 Token 生成](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/state.dart#L5107-L5126) · [监听与请求处理](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/mcp_server.dart#L81-L238) · [工具可用性](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/tool_registry.dart#L230-L290)

**建议。** 在播放端启用 MCP 和 Bearer 认证，由管理员将实际端口和 MCP Token 配给控制服务。控制服务校验上游目标为预期回环地址并禁止重定向。浏览器只与控制服务交互，浏览器授权采用独立的启用密钥和会话。部署时由控制服务持有 MCP Token，禁止把它放入浏览器响应、日志、进程参数或二维码。[ADR 0001](../adr/0001-independent-control-service.md) · [MCP 传输安全要求](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports#security-warning)

## 2. Streamable HTTP 与 TypeScript SDK

**已确认。** MCP 2025-03-26 定义单个 HTTP 端点，客户端以 POST 发送消息并声明接受 JSON 和 SSE。服务器可以给 POST 请求返回 JSON 或 SSE，允许独立 GET 通知流。该传输接替 2024-11-05 的 HTTP+SSE 传输。YesPlayMusic 报告首选协议版本 `2025-03-26`，也接受 `2024-11-05` 的版本字符串。其 `/mcp` 实际走 Streamable HTTP，POST 请求响应为 JSON，通知使用 GET SSE。对方接受旧版本字符串并不足以证明独立的旧 HTTP+SSE 端点。2026-07-28 版规范改用现代发现和请求元数据，连接此播放器应使用 SDK 的旧协议握手路径。[2025-03-26 传输规范](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports) · [2026-07-28 传输规范](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports) · [上游协议版本](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/json_rpc.dart#L1-L7) · [上游方法分发](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/mcp_server.dart#L296-L536)

| SDK | 截至核对日的 npm 稳定版本 | 部署判断 |
| --- | --- | --- |
| `@modelcontextprotocol/client` | **2.4.0**，Node.js `>=20` | 官方 v2 稳定主线。主入口导出 `Client`、`StreamableHTTPClientTransport`。显式使用 `versionNegotiation: { mode: 'legacy' }` 和 `supportedProtocolVersions: ['2025-03-26']`，使握手直接提议所需版本。**首版锁定此版本**。 |
| `@modelcontextprotocol/sdk` | **1.32.2**，Node.js `>=18` | 官方 v1 维护线。客户端可使用 `@modelcontextprotocol/sdk/client/index.js` 与 `@modelcontextprotocol/sdk/client/streamableHttp.js`，先提议 `2025-11-25`，仍可接受 `2025-03-26`。作为兼容性备选，保持一套生产适配器。 |

[npm v2 客户端包元数据](https://registry.npmjs.org/@modelcontextprotocol%2fclient/2.4.0) · [官方 SDK 2.4.0 发布记录](https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/v2.4.0) · [v2 客户端握手实现](https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.4.0/packages/client/src/client/client.ts#L1004-L1116) · [npm v1 包元数据](https://registry.npmjs.org/@modelcontextprotocol%2fsdk/1.32.2) · [官方 v1 维护线](https://github.com/modelcontextprotocol/typescript-sdk/tree/v1.x)

**隔离实测。** 分别在本机 Node.js `v26.13.1` 和便携运行时候选 `v24.23.0` 上使用 npm 发布的两个版本，与模拟 v3.1.1 线协议的临时回环 HTTP 服务交互。v2 依次执行 `initialize`、`notifications/initialized`、GET SSE、`tools/list`、`tools/call`、再次列工具和 DELETE。测试断言了 Bearer、协商版本和会话头，验证 JSON 文本工具结果，并用模拟 404 验证 `SdkHttpError.status === 404`。此次 404 的 SDK `code` 为 `CLIENT_HTTP_NOT_IMPLEMENTED`，业务应按 HTTP 状态和请求阶段识别。v1 验证了由 `2025-11-25` 提议降至 `2025-03-26`、后续请求头和模拟 404 的 `StreamableHTTPError.code === 404`。两套运行时的结果一致，均使用合成响应。真实播放器与最终随包提供的 Node.js 补丁版本须联合验收。[v2 HTTP 传输源码](https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.4.0/packages/client/src/client/streamableHttp.ts) · [v1 HTTP 传输源码](https://github.com/modelcontextprotocol/typescript-sdk/blob/v1.x/src/client/streamableHttp.ts)

## 3. Node.js 本机连接

**建议。** 控制服务持有一个活动的 `Client` 和 `StreamableHTTPClientTransport`，令 transport 的 `requestInit.headers` 提供固定 Bearer，并设置 `redirect: 'error'`。本地 Bearer 由管理员配置，客户端无需发起 OAuth 流程。给握手及请求设置有界超时。可用 `client.connect` 处理初始化，使用 `client.listTools` 建立能力表，使用 `client.callTool` 发送明确的工具和参数。由控制服务管理快照和重连，浏览器的连接数量不影响播放器接口会话数。[v2 transport 选项](https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.4.0/packages/client/src/client/streamableHttp.ts#L150-L228) · [v2 客户端 API](https://github.com/modelcontextprotocol/typescript-sdk/blob/v2.4.0/packages/client/src/client/client.ts) · [ADR 0001](../adr/0001-independent-control-service.md)

**建议。** Windows 便携包候选运行时为维护中的 **Node.js 24 LTS** 最新安全补丁，发布时固定具体补丁和依赖锁文件。Node.js 24 构建矩阵列出 Windows 10 或更高版本的 x64 为 Tier 1、ARM64 为 Tier 2，并附操作系统生命周期等条件。首发安装验收应明确列出实际验证过的 Windows 版本、架构和补丁范围。Node.js 24.23.0 已通过隔离 SDK 实测，最终发布产物仍需重复测试。[Node.js 发行线](https://nodejs.org/en/about/previous-releases) · [Node.js 24 支持平台](https://github.com/nodejs/node/blob/v24.x/BUILDING.md#platform-list) · [Windows 10 Home/Pro 生命周期](https://learn.microsoft.com/en-us/lifecycle/products/windows-10-home-and-pro)

## 4. 会话、初始化、重连与错误

**已确认。** 旧协议先由客户端发送带有协议版本、能力和客户端信息的 `initialize` 请求。接受双方共有的版本后，客户端保留服务器提供的 `Mcp-Session-Id` 并发送 `notifications/initialized`，随后在会话请求中保留该 ID。SDK 自动存储该 ID，并在协商后发送 `MCP-Protocol-Version`。播放器暴露 `tools.listChanged` 与 `resources` 能力。合规客户端按正常握手工作。上游允许缺失 ID 的普通 POST 使用临时而未登记的会话，GET SSE 则要求已登记的会话。旧 ID 会在普通 POST 或 GET 得到 404。无 SSE 通知通道且 30 分钟无请求的会话可被回收，播放器退出后服务与会话随进程消失。正常停止时可尽力 DELETE，然后关闭 transport。[规范生命周期](https://modelcontextprotocol.io/specification/2025-03-26/basic/lifecycle) · [规范会话管理](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports#session-management) · [后续请求协议版本头](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#protocol-version-header) · [上游会话实现](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/mcp_server.dart#L247-L302) · [SSE 与 DELETE 实现](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/mcp_server.dart#L417-L454)

| 信号 | 控制服务处理建议 |
| --- | --- |
| 从未连通、拒绝连接、网络中断、连续读取超时 | 标记播放器未连接或不可用，保留面板和授权。一个后台连接循环按带随机扰动的指数退避重连，设上限，例如 1–30 秒。必要时把最后快照标为过期。 |
| 已建立会话的 MCP 请求得到 HTTP 404 | 丢弃旧 client/transport，创建新实例，以无旧 ID 重新初始化。初次请求就 404 时也核对端点配置。 |
| HTTP 401 / 403 | 区分凭据问题与请求拒绝，记录归类后的诊断，减少快速重试。配置更新后重新握手。 |
| HTTP 400 / 405 / 415，握手版本不兼容 | 先检查 URL、方法、请求格式、客户端版本或 GET 的会话头。保留精简诊断并抑制失败风暴。 |
| JSON-RPC `error` | 通过协议错误处理，包括解析、方法、参数或内部错误。将明确的输入拒绝与连接失败区分。 |
| HTTP/JSON-RPC 成功但 `result.isError === true` | 工具执行失败，例如源不支持、索引超界或参数缺失。工具结果的文本字段包含错误说明，有时附源错误码。 |
| 控制操作发出后超时或断线 | 将结果标为未确认。恢复时重新查询工具和完整状态，让用户据此决定是否重试。尤其避免自动重发切歌、切换、加入队列和按序号修改。 |

每次重连先验证工具和参数契约，再读取播放状态和队列，发布新的完整快照后恢复操作。会话世代变化时作废旧请求的返回值。能力不完整时保留可用的读取和控制功能。收到 `notifications/tools/list_changed` 后强制刷新工具列表。上游 GET SSE 中断可单独处理，若 POST 读取仍正常，播放器可继续提供状态。SSE 心跳每 25 秒发送注释，上游工具通知未写出事件 ID，也没有对应的 `Last-Event-ID` 回放实现。[上游通知与心跳](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/tool_registry.dart#L173-L210) · [上游错误封装](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/json_rpc.dart#L8-L60) · [上游工具分派错误](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/tool_registry.dart#L359-L409) · [ADR 0002](../adr/0002-centralized-playback-state-sync.md)

## 5. 播放、搜索与队列工具

**已确认。** 以下参数以 v3.1.1 标签中的 inputSchema 和处理器为准。对控制端暴露经过校验的领域操作。上游部分处理器会强转输入，控制服务应使用确定的参数类型。工具结果一般是 `result.content` 中 `type: "text"` 的 JSON 字符串，专辑封面可以作为额外图像项返回。按内容类型解码并验证数据形状，处理 `isError`。[核心工具](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/tools_core.dart) · [工具结果包装](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/json_rpc.dart#L41-L63)

| 功能 | 工具 | 入参与结果 |
| --- | --- | --- |
| 当前播放 | `get_now_playing` | 可选 `includeArtwork: boolean`，默认 `false`。返回播放状态、是否有队列、位置和时长（秒）、进度比例、音量、静音、随机、循环、收藏和歌词标志、队列位置及长度、曲目信息和当前源。曲目源与 ID 为可选字段。 |
| 播放控制 | `control_playback` | 必填 `action`。下表给出各动作的 `value`。返回处理后的播放快照。 |
| 搜索 | `search_music` | 必填非空 `query: string`。可选 `kind` 为 `tracks`（默认）、`albums`、`artists`、`playlists`。可选 `source: string` 为源 ID 或 `all`，省略时优先当前源，当前源缺少搜索能力时可选择支持的源。需要限定当前源时应显式传源 ID。整数 `offset` 默认 0，处理器限制至 0–10000。整数 `limit` 每源 1–50，默认 15。结果包含 `more`，实体数组可缺省，`errors` 可能包含部分源报错。 |
| 播放搜索结果 | `play_tracks` | 二选一传非空 `query` 或 `id`，两者同时提供时查询优先。可附 `source`（默认当前源）。按 ID 时 `kind` 为 `track`（默认）、`album`、`playlist`。曲目可附 `title`、`artist`、`album`、整数 `duration`（秒）。查询路径会用可播放的搜索结果创建新队列，从首条开始。按曲目 ID 播放时会跳转到已在队列中的曲目，或把新曲目插到当前曲目之后（空队列则直接建立）。点选确定结果时传源和 ID。 |
| 队列 | `manage_queue` | 按 Schema 显式传 `action`，下表给出各动作。 |
| 延迟工具 | `ypm_discover_tools`、`ypm_call_tool` | 前者可传 `category` 或 `query`，`includeSchema`、`enable` 均默认 `true`。后者传必填 `name` 及可选对象 `arguments`。 |

[状态字段](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/resources.dart#L73-L101) · [搜索和按标识播放](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/tools_core.dart#L230-L491) · [延迟工具](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/tools_core.dart#L608-L730) · [底层曲目及播放列表语义](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/state.dart#L3692-L3760)

| `control_playback.action` | `value` |
| --- | --- |
| `play`、`pause`、`toggle`、`next`、`prev` | 无。 |
| `seek`、`seek_by` | 有限数值，单位秒。分别为绝对位置与有符号偏移。播放器将目标限制到有效时长范围，时长未知时绝对跳转处理可直接返回。 |
| `volume` | 数值 0–1。播放器会限制范围，设为 0 会将静音状态设为真。 |
| `mute`、`shuffle` | 布尔值将状态设到目标值，省略时切换。 |
| `repeat` | `off`、`all`、`one`，也接受布尔值（false → off，true → all），省略时切换。 |

[播放控制分支](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/tools_core.dart#L132-L228) · [进度边界](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/state.dart#L3595-L3616) · [音量行为](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/state.dart#L4568-L4578)

| `manage_queue.action` | 参数与行为 |
| --- | --- |
| `list` | 可选整数 `offset`（默认 0）和 `limit`（1–100，默认 30）。返回当前索引、总数、队列名及曲目切片，每项有零基 `index` 和 `current`。 |
| `play_at`、`remove` | 必须传当前队列范围内的零基整数 `index`。 |
| `add_next`、`add_end` | 非空曲目 `id` 必填。可选源 `source`（默认当前源）、`title`、`artist`、`album` 和整数 `duration`（秒）。 |
| `clear` | 无附加参数。 |

**建议。** 队列位置操作携带控制服务发布的队列版本，控制服务串行化自身写操作，并在执行前复读相关队列位置以核对身份和版本。已变化则以冲突响应刷新队列。清空队列会停止播放、重置位置并清除已保存的队列状态。删除唯一曲目会走清空分支，删除当前曲目会重置位置并同步播放器。控制端可提示这些操作的影响，完成后立即读取状态。播放器接口的写入只有位置参数，桌面端可能在最后一次查询与写入之间改队列，仍有竞争窗口。验收须包括重复曲目、长队列分页、桌面和浏览器并发改队列。[底层移除及清空语义](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/state.dart#L3808-L3856) · [队列参数和处理器](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/tools_core.dart#L494-L607) · [ADR 0002](../adr/0002-centralized-playback-state-sync.md)

## 6. Express 安全 Web API

**建议。** Express 5 可同时提供静态面板、HTTP API 与浏览器 SSE。核对日 npm 稳定版为 **5.3.0**，要求 Node.js `>=18`，可与候选 Node.js 24 搭配。由 Node.js HTTPS 服务器加载管理员提供的证书和私钥，在选定局域网 IP 显式绑定。初始化时检查证书有效期、私钥匹配、证书标识覆盖访问的 IP 或主机名。控制设备信任本地 CA 后使用一致的 HTTPS 地址和二维码。防火墙按实际局域网入口放行，MCP 保留回环绑定。[官方 Express 包元数据](https://registry.npmjs.org/express/5.3.0) · [Node.js 24 HTTPS API](https://nodejs.org/docs/latest-v24.x/api/https.html#httpscreateserveroptions-requestlistener) · [ADR 0003](../adr/0003-local-https-and-browser-authorization.md)

- 面板、JSON API、SSE 使用同一 HTTPS Origin。校验 Host 与配置的 HTTPS 地址，对启用授权和状态变更请求校验精确 Origin，有明确的 CSRF 策略。控制操作要求正确的 JSON 媒体类型，保持 CORS 关闭，并为浏览器设置适当的 CSP 和其他安全响应头。[Express 安全实践](https://expressjs.com/en/advanced/best-practice-security/) · [OWASP CSRF 指引](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- 启用密钥交换端点限速，存储带盐的慢哈希。为浏览器签发独立的不可预测标识，服务端持久化授权，Cookie 设置 `Secure`、`HttpOnly`、`SameSite=Strict`、`Path=/` 及明确有效期，可用 `__Host-` 前缀。撤销全部授权或启用密钥泄露后轮换时，同步关闭已打开的 SSE，后续 API 和 SSE 连接须重新授权。[Express Cookie 安全实践](https://expressjs.com/en/advanced/best-practice-security/#use-cookies-securely) · [WHATWG SSE API](https://html.spec.whatwg.org/multipage/server-sent-events.html#the-eventsource-interface) · [ADR 0003](../adr/0003-local-https-and-browser-authorization.md)
- 为播放、搜索和队列定义明确的 API 动作及参数白名单。限制请求体、搜索分页、频率、上游并发和每个浏览器的 SSE 连接数，避免慢客户端积压。上游 Token、Cookie、MCP 会话 ID、私钥及原始异常堆栈不进入 API 响应、前端或日志。[Express 安全实践](https://expressjs.com/en/advanced/best-practice-security/) · [ADR 0001](../adr/0001-independent-control-service.md) · [ADR 0004](../adr/0004-windows-portable-deployment.md)

## 7. WebSocket、轮询与浏览器 SSE

**已确认。** YesPlayMusic 的 GET SSE 通道发送 `notifications/tools/list_changed` 以及注释心跳。应用状态监听用音乐源及相关能力的指纹判断工具列表是否变化。资源只注册列表和读取，分发器未实现播放资源订阅。播放、进度、音量、队列没有对应的上游推送事件。[上游通知条件](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/mcp_server.dart#L130-L154) · [上游 JSON-RPC 分发](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/mcp_server.dart#L456-L536) · [资源实现](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/resources.dart)

| 浏览器方案 | 对首版的影响 |
| --- | --- |
| 浏览器轮询控制服务 | 容易实现，浏览器数量会线性增加 HTTP 请求，刷新延迟受轮询间隔影响。控制服务共享缓存仍可隔离上游请求负载。 |
| WebSocket | 支持双向连接，可统一传递命令和事件。首版已通过 HTTP 请求实现操作，需要另外实现重连、全量恢复、升级端点授权及流量管理，仍须轮询真正的播放状态。 |
| HTTP 操作 + 浏览器 SSE | 同源 Cookie 可供普通 API 和 SSE 使用。浏览器可通过 EventSource 自动重连，服务端在每次连接后先发完整快照，再发变化。与 ADR 0002 一致。 |

[WHATWG WebSockets](https://websockets.spec.whatwg.org/) · [WHATWG EventSource 和重连](https://html.spec.whatwg.org/multipage/server-sent-events.html) · [ADR 0002](../adr/0002-centralized-playback-state-sync.md)

**建议。** 控制服务进行单份无重叠轮询，首版以约 1 秒为播放状态观察预算，实测后调整节拍。高频调用 `get_now_playing` 时禁用图像附件，浏览器在两个快照之间按播放标志和时间戳估算进度。队列可分开读取和分页，队列索引、长度或名称变化时立即刷新。等长重排可能不改变这些字段，仍需周期性检查队列内容，并在位置写入前复读。控制动作完成后立即复读状态，在播放器动作异步生效时继续用轮询纠正。SSE 每次重连先发带版本的完整状态，连接存活期按需发状态变化和心跳，清理掉线或背压过大的流。约 1 秒是桌面播放操作的同步目标，长队列内容变化和高延迟音乐源须单独量测。[ADR 0002](../adr/0002-centralized-playback-state-sync.md) · [上游快照字段](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/mcp/resources.dart#L73-L101) · [WHATWG 事件流编写说明](https://html.spec.whatwg.org/multipage/server-sent-events.html#authoring-notes)

## 8. Windows 10/11 登录启动、守护与恢复

**已确认。** Task Scheduler 支持按用户的登录触发器，使用交互式用户安全令牌运行任务，可设置失败重启、重试间隔和次数、实例策略与执行时间上限。默认 72 小时执行上限会终止长期任务，`PT0S` 表示无时限。重启任务与控制服务重连播放器属于不同层级。[Microsoft 登录触发器](https://learn.microsoft.com/en-us/windows/win32/taskschd/logontrigger) · [Microsoft 交互式登录类型](https://learn.microsoft.com/en-us/windows/win32/taskschd/principal-logontype) · [Microsoft 任务设置](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtasksettingsset) · [Microsoft 失败重启](https://learn.microsoft.com/en-us/windows/win32/taskschd/taskschedulerschema-restartonfailure-settingstype-element) · [Microsoft 执行时限](https://learn.microsoft.com/en-us/windows/win32/taskschd/tasksettings-executiontimelimit) · [Microsoft 任务 XML 架构](https://learn.microsoft.com/en-us/windows/desktop/taskschd/task-scheduler-schema)

**建议。** 初始化脚本登记指定用户的登录触发器，使用交互式登录与最低权限。任务指向稳定的绝对可执行路径及工作目录，保持控制服务为实际受监控的任务进程。如果需启动包装器，须等待子进程并传递退出码。设置 `IgnoreNew` 防止重复启动，将执行时间设为无时限，并明确电池策略和有限重启参数，例如每 1 分钟重试，最多 3 次。记录启动及退出诊断，使用任务状态、上次运行结果和本地轮转日志定位启动失败。测试故障退出触发恢复及重试用尽场景。[Microsoft 任务动作](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtaskaction) · [Microsoft 任务设置](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtasksettingsset) · [ADR 0004](../adr/0004-windows-portable-deployment.md)

**建议。** YesPlayMusic 本身由用户或既有启动配置启动。启动时播放器尚未就绪、播放器退出或网络暂时不可用时，由控制服务继续提供面板并执行重连。控制服务进程异常退出由任务计划程序有限恢复。进程仍活着但卡死时，失败重启无法观察到退出，应先验收有界超时与事件循环响应，确需监控卡死时再评估独立健康探测。便携 ZIP 沿用 ADR 0004 的未签名发布和 SHA-256 校验，程序与配置、证书、浏览器授权分别存放。升级与回退验证数据继续可用。以运行用户可读的权限保存私钥及 MCP Token，轮转日志记录状态变化和失败原因，避免保存凭据。[Microsoft 失败重启](https://learn.microsoft.com/en-us/windows/win32/taskschd/taskschedulerschema-restartonfailure-settingstype-element) · [ADR 0002](../adr/0002-centralized-playback-state-sync.md) · [ADR 0004](../adr/0004-windows-portable-deployment.md)

## 首版决策与验收

1. **播放器接口。** 按 ADR 0001 固定 YesPlayMusic 3.1.1 和 Streamable HTTP，锁定 `@modelcontextprotocol/client@2.4.0`，显式使用 `2025-03-26` 旧协议。**待验证**在真实安装包验证界面启用、回环监听、401、有效 Token 握手、工具清单、GET 通知与播放器重启后旧会话 404。
2. **播放控制。** 按 ADR 0002 实施控制服务集中轮询、操作后复读、HTTP 指令与 SSE 全量恢复。**待验证**本地库和计划支持的插件源分别执行搜索、选曲、上下曲、暂停、进度、音量、静音及首版队列操作。量测桌面操作到手机面板的同步延迟，覆盖空队列、源切换、过期索引、多个控制端和不确定操作结果。
3. **局域网入口。** 按 ADR 0003 部署同源 HTTPS 和每浏览器持久化授权。**待验证**证书信任和访问标识、选定网卡边界、启用密钥限速、浏览器和控制服务重启后授权保留、撤销已打开的 SSE、跨域请求拒绝。在 Windows Edge、Android Chrome 和 iPhone 或 iPad Safari 上分别验证本地 CA 信任、首次授权、浏览器重开后免输密钥、播放控制与 EventSource 恢复。
4. **便携部署。** 按 ADR 0004 通过 ZIP、SHA-256 和登录任务交付。**待验证**在 Windows 10/11 的目标构建及架构上，用随包 Node.js 验收重新登录、重复触发、进程故障恢复、失败次数上限、72 小时以上的配置行为、播放器晚启动、升级与回退。

可自动化复测包括协议握手与会话失效、参数校验、过期队列冲突、授权撤销及接收完整快照。真实播放器、真机浏览器的证书信任和 Windows 登录任务按上述安装矩阵做冒烟验收。

当前证据覆盖发行记录、上游标签源码、官方协议及组件文档、本机文件版本信息和隔离 SDK 协议实测。实际播放器的带认证会话、音乐源行为及 Windows 任务部署以这些验收项为准。
