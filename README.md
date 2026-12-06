# YesPlayMusic-Remote

在同一局域网内，从浏览器控制 Windows 10/11 播放端上的 YesPlayMusic。首版验收基线是 YesPlayMusic 3.1.1。

[下载 Windows x64 便携包](https://github.com/fqzhou98/YesPlayMusic-Remote/releases) · [项目 Spec](docs/SPEC.md)

## 控制面板

- 「播放」查看状态、调整音量和进度，管理当前播放队列。
- 「搜索」在当前音乐源找歌，可立即播放、排在下一首或加入队尾。
- 「歌单」浏览已登录账号的歌单，打开后点击曲目行播放。兼容的多音源插件可同时展示 QQ 音乐账号歌单。
- 「每日推荐」在网易云音乐和 QQ 音乐之间切换，读取播放端绑定账号的日推。支持通过已安装的 [小林的音源扩展](https://github.com/Linmord/ypm-plugin-lingaiyuelx) 读取，两边各自使用自己的账号。
- 浏览歌单和推荐时可用底部播放条切歌。播放状态通过 SSE 同步到各已授权浏览器。

## 在播放端安装

1. 安装并启动 YesPlayMusic，在「设置 → MCP」启用播放器接口，保留回环监听。记下实际端口。若启用 MCP Token，请在初始化时输入它。
2. 为选定的局域网接口保留固定 IPv4 地址，或配置指向该地址的稳定局域网主机名。准备与访问地址匹配的 PEM 证书和私钥，让控制设备信任签发它的 CA。可使用本地 CA，无需付费证书。将私钥放在播放端当前用户可安全访问的位置。
3. 解压经 SHA-256 校验的便携包。以负责运行 YesPlayMusic 的 Windows 用户在 PowerShell 执行以下脚本。它会提示配置 HTTPS、启用密钥和可选的 MCP Token，并登记该用户的登录任务。

```powershell
.\scripts\windows\setup.ps1
```

4. 如防火墙阻止跨设备访问，在管理员 PowerShell 中为相同地址和端口放行。接口必须使用 Windows 专用网络配置。

```powershell
.\scripts\windows\firewall.ps1 -BindAddress 192.168.1.10 -Port 3888
```

5. 在控制设备上打开配置的 HTTPS 地址，或扫描面板「连接其他设备」的二维码。每个浏览器首次输入启用密钥。播放端关闭 YesPlayMusic 时，面板仍可打开，并在播放器恢复后重新同步。

## 管理

设置位于当前用户的 `%LOCALAPPDATA%\YesPlayMusic-Remote`，运行日志为其中的 `service.log`。以下命令应在播放端运行，便携包使用 `.\runtime\node.exe`，源码目录可用已安装的 `node.exe`。

```powershell
.\runtime\node.exe .\src\config.js revoke
```

该命令使所有现有浏览器授权失效。需要更换启用密钥时，将新值安全地读入 `YPM_ADMIN_KEY`，运行 `src/config.js rotate-key`，随即从当前 shell 清除变量。在 PowerShell 7 可用：

```powershell
try {
  $env:YPM_ADMIN_KEY = Read-Host '新启用密钥' -MaskInput
  .\runtime\node.exe .\src\config.js rotate-key
} finally {
  Remove-Item Env:YPM_ADMIN_KEY -ErrorAction SilentlyContinue
}
```

更新 MCP Token 时重新运行 `setup.ps1 -UpdateMcpToken`。更换访问地址后重新配置证书和防火墙，控制端需重新授权。

升级或回退前停止登录任务，保留旧应用目录与数据备份。将对应版本解压到新目录，从该目录重新运行初始化脚本，使用原访问地址和证书，以便任务指向相应版本。若防火墙规则绑定的程序路径变化，重新登记该规则。卸载使用 `uninstall.ps1`，默认保留数据；只有明确选择 `-PurgeData` 才会清除。移除防火墙规则需在管理员 PowerShell 执行 `firewall.ps1 -Remove`。

## 从源码开发与打包

使用 Node.js 24 LTS。

```powershell
npm ci --ignore-scripts
npm test
```

源码目录的 `setup.ps1` 会使用本机 Node.js。打包时向以下脚本提供官方 Node.js 24 Windows ZIP 和对应 SHA-256，输出位于 `dist/`。

```powershell
.\scripts\windows\package.ps1 -NodeZip <Node.js ZIP 路径> -NodeSha256 <官方 SHA-256>
```

开发与发布验收以 Spec 为准。技术原型保存在 `prototypes/mcp-lan/`。
