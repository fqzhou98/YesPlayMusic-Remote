# YesPlayMusic-Remote

在同一局域网内，从浏览器控制 Windows 10/11 播放端上的 YesPlayMusic。首版验收基线是 YesPlayMusic 3.1.1。

[下载 Windows x64 便携包](https://github.com/fqzhou98/YesPlayMusic-Remote/releases) · [项目 Spec](docs/SPEC.md)

## 控制面板

- 「播放」查看状态、调整音量和进度，管理当前播放队列。
- 「搜索」在当前音乐源找歌，可立即播放、排在下一首或加入队尾。
- 「歌单」浏览已登录账号的歌单，打开后点击曲目行播放。兼容的多音源插件可同时展示 QQ 音乐账号歌单。
- 「每日推荐」在网易云音乐和 QQ 音乐之间切换，读取播放端绑定账号的日推。支持通过已安装的 [小林的音源扩展](https://github.com/Linmord/ypm-plugin-lingaiyuelx) 读取，两边各自使用自己的账号。
- 浏览歌单和推荐时可用底部播放条切歌。播放状态通过 SSE 同步到各已授权浏览器。

## 在 Windows 播放端安装

A 电脑负责播放音乐和运行控制服务。手机、平板和其他电脑通过同一局域网里的浏览器遥控 A。便携包自带 Node.js。

### 1. 下载并进入解压目录

从 [Release 页面](https://github.com/fqzhou98/YesPlayMusic-Remote/releases)下载 Windows x64 ZIP 和 SHA-256 文件，对照以下命令的结果核验 ZIP，再解压到固定目录。

```powershell
Get-FileHash -Algorithm SHA256 .\YesPlayMusic-Remote-0.1.0-win-x64.zip
Set-Location -LiteralPath 'D:\Apps\YesPlayMusic-Remote'
Test-Path .\scripts\windows\setup.ps1
```

把示例目录换成解压后能同时看到 `runtime`、`src` 和 `scripts` 的那一层。`Test-Path` 应显示 `True`。运行后面的相对路径命令时，PowerShell 要保持在该目录。

使用 `v0.1.0` 便携包时，先从 [main 下载源码 ZIP](https://github.com/fqzhou98/YesPlayMusic-Remote/archive/refs/heads/main.zip)。把源码里的 `scripts/windows` 内容和 `src/main.js` 复制到便携包的对应位置，覆盖同名文件，再按下面步骤安装。其余文件继续使用便携包版本。

### 2. 在 YesPlayMusic 开启 MCP，并确认 A 的局域网地址

打开 YesPlayMusic，在「设置 → MCP」启用播放器接口。默认地址是 `127.0.0.1:18888`。记下端口，如果你启用了 MCP Token，也需要在安装时输入它。控制端在浏览器里输入的是另一个启用密钥。

```powershell
Get-NetIPConfiguration | Format-Table InterfaceAlias, IPv4Address, IPv4DefaultGateway
```

选中与控制设备同一局域网的以太网或 Wi-Fi IPv4。建议在路由器上为这块网卡保留地址，或配置一个稳定的局域网主机名。下方的 `192.168.1.10` 和 `3888` 都是示例。

### 3. 准备 HTTPS 证书

已有证书时，准备和访问地址匹配的证书与私钥 PEM 文件；也可以使用以下脚本在 A 电脑生成本地 CA 和服务器证书。生成脚本需在 [PowerShell 7](https://learn.microsoft.com/zh-cn/powershell/scripting/install/installing-powershell-on-windows) 中运行。

```powershell
.\scripts\windows\new-local-certificate.ps1 -Address 192.168.1.10 -TrustCurrentUser
```

把 `-Address` 换成访问时使用的 IP 或主机名，省略 `https://` 和端口。脚本会输出服务器证书 `server-chain.pem`、私钥 `server-key.pem` 和公开 CA `YesPlayMusic-Remote-A-CA.cer` 的路径。服务器私钥留在 A 电脑。控制设备只需要拿到并信任公开的 `.cer` 文件。若续期或地址变更，使用新的输出目录，重新配置证书并更新各设备的信任。

### 4. 初始化并启动控制服务

以平时运行 YesPlayMusic 的 Windows 用户，在安装目录执行：

```powershell
.\scripts\windows\setup.ps1
```

按提示填写网卡 IP、HTTPS 地址（例如 `https://192.168.1.10:3888`）和上一步的两个 PEM 文件路径。首次配置时设置网页启用密钥，并按播放器的实际配置填入 MCP Token。MCP 使用了自定义端口时，用 `setup.ps1 -McpPort <实际端口>`。

已注册控制服务后，若也希望 YesPlayMusic 在登录时启动，可在播放器已打开的情况下运行：

```powershell
$player = Get-Process YesPlayMusic | Where-Object Path | Select-Object -First 1 -ExpandProperty Path
.\scripts\windows\startup.ps1 -PlayerExecutable $player
```

如果 YesPlayMusic 已有其他登录启动项，可以只运行 `startup.ps1`。控制服务登录后在后台运行，并每两分钟有一次补启动机会，已运行时会忽略重复触发。可关闭部署窗口。重启后需要登录该 Windows 用户，锁屏时可继续使用。

### 5. 本机访问成功后，再连接其他设备

先在 A 的浏览器打开刚配置的 HTTPS 地址，输入启用密钥并检查能否读取当前曲目。如果 A 能打开而其他设备打不开，确认设备在同一局域网，并先导入公开 CA 证书。再用管理员 PowerShell 在安装目录放行实际网卡的地址和端口：

```powershell
.\scripts\windows\firewall.ps1 -BindAddress 192.168.1.10 -Port 3888
```

放行脚本要求选定网卡为 Windows「专用网络」；只在你信任的家庭或办公网络上使用。控制端可以手动打开 HTTPS 地址，也可以扫描面板「连接其他设备」的二维码。每个浏览器首次输入一次启用密钥。

### 排查打不开的情况

| 现象 | 检查 |
| --- | --- |
| PowerShell 提示找不到脚本 | 运行 `Get-Location` 和 `Test-Path .\scripts\windows\setup.ps1`，确认当前目录是解压后的安装目录。 |
| A 本机也打不开网页 | 运行 `Get-ScheduledTask -TaskName YesPlayMusic-Remote` 查看后台任务。需要立即启动时使用 `Start-ScheduledTask -TaskName YesPlayMusic-Remote`。 |
| 网页能打开，提示播放器未连接 | 在 A 打开 YesPlayMusic，核对 MCP 是否开启和端口、Token 是否一致。 |
| 只有其他设备打不开或提示证书问题 | 检查同网段、A 的当前 IP、Windows 防火墙和设备对公开 CA 的信任。 |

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

升级或回退前先禁用、再停止 `YesPlayMusic-Remote` 任务，避免恢复触发器在替换文件时启动服务。保留旧应用目录和数据备份。在新目录运行 `startup.ps1` 即可沿用原配置和证书。若防火墙规则绑定的程序路径变化，重新登记该规则。卸载使用 `uninstall.ps1`，默认保留数据；只有明确选择 `-PurgeData` 才会清除。移除防火墙规则需在管理员 PowerShell 执行 `firewall.ps1 -Remove`。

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
