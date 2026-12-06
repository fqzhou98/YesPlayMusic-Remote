# YesPlayMusic MCP 局域网技术原型

这个独立原型验证从浏览器到 Express，再到真实 YesPlayMusic 的播放控制，以及 MCP 会话失效后的恢复。依赖、测试和临时页面都在本目录内。

## 本地运行

在 YesPlayMusic 的「设置 → MCP」启用服务，准备至少两首可播放的测试曲目。安装 Node.js 24 后，在 PowerShell 进入本目录执行：

```powershell
npm ci --ignore-scripts
$env:PROTOTYPE_KEY = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:PROTOTYPE_KEY
npm start
```

在 `http://127.0.0.1:3888/` 输入终端里显示的**原型访问密钥**，然后点击读取状态或播放操作。MCP 固定连接 `127.0.0.1`，端口默认 `18888`。若播放器启用了 MCP Token，通过 PowerShell 的 `$env:MCP_TOKEN = Read-Host 'MCP Token' -MaskInput` 传给 Node.js。浏览器只需要原型访问密钥。

要从局域网访问，在启动前把 `BIND_HOST` 设为播放端指定网卡的私有 IPv4 地址，再用该地址和端口打开页面。默认仅监听本机。可用 `MCP_PORT` 和 `PORT` 分别覆盖 MCP 和 Web 端口。局域网模式使用明文 HTTP，仅适合可信网络上的临时测试，用完按 Ctrl+C 关闭。原型访问密钥通过 `X-Prototype-Key` 发送。

| 请求 | 行为 |
| --- | --- |
| `GET /api/playback` | 调用 `get_now_playing`，返回精简快照 |
| `POST /api/playback/pause` | 暂停 |
| `POST /api/playback/play` | 播放 |
| `POST /api/playback/next` | 下一首 |

其他操作没有 MCP 入口。缺少或错误的原型密钥返回 401，Host 或 Origin 不匹配返回 403。播放器未就绪或已断开时返回 503；如果指令已发送但未确认结果，API 返回 `operation_unconfirmed`。恢复连接后重新读取状态，再决定是否重复操作。

## 实际测试结果

| 验证项 | 环境与观察 |
| --- | --- |
| 回环监听与真实初始化 | 本机 YesPlayMusic 3.1.1。启用后观察到 `127.0.0.1:18888` 监听，`/health` 报告 `2025-03-26`。原型完成握手、取得会话 ID、列出两个所需工具并成功读取播放快照。 |
| 浏览器与播放控制 | Node.js 24、Express 和本机 Chrome。Chrome 通过选定网卡的局域网 IPv4 地址访问，未填原型密钥时返回 401。输入密钥后实际暂停、播放和下一首均成功。通过后续读取确认播放标志先变为暂停再恢复播放，112 首测试队列的零基位置由 1 变为 2。 |
| 真实会话失效 | 仅向真实播放器 DELETE 原型自身的 MCP 会话。DELETE 返回 200，随后浏览器读取返回 503，再次读取返回 200；观察到两个不同的会话 ID，队列位置保持为 2。 |
| 整端口断线与不确定写入 | `npm test` 使用隔离的回环 MCP 模拟服务。模拟服务核对 Bearer 和会话头，测试真实 Express API。覆盖跨 Origin 拒绝、工具白名单、旧会话 404、新会话恢复，以及停止并重启监听端口后重新连接。模拟「下一首已执行但响应失败」时，确认控制服务未再次发送该指令。 |

## 尚未解决的风险

- 真机测试使用当前无需 MCP Token 的本机配置。Bearer 请求头已由模拟服务验证；启用真实播放器 Token 后的握手和拒绝行为仍待验收。
- Chrome 与服务在同一台 Windows 主机上，通过网卡地址测试。另一台设备跨局域网接入及 Windows 防火墙规则仍待验收。真实故障测试覆盖了会话失效；播放器完全退出并重新启动的场景由模拟服务覆盖，仍需真机验收。
- 临时 HTTP 会明文传输原型访问密钥。首版仍按设计使用 HTTPS 和可撤销、可持久化的浏览器授权。

## 对正式架构的建议

1. 保留单个 MCP 会话和固定操作映射。增加可诊断的错误分类，区分认证拒绝、连接失败、会话失效、工具拒绝和操作结果未知。把会话 ID 和 Token 留在后端。
2. 保留操作后复读。浏览器测试通过后续独立快照确认实际播放效果，正式 API 不宜把工具应答直接当作最终状态。服务统一轮询，再利用 SSE 同步给浏览器。
3. 在真实安装包上补测关闭和启动播放器、带 Token 的会话、跨设备 HTTPS 与恢复流程，再固化正式部署行为。

[项目调研报告](../../docs/research/yesplaymusic-remote-technical-research.md)
