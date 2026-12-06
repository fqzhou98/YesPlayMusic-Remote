[CmdletBinding()]
param(
    [string]$Origin,
    [string]$BindAddress,
    [string]$Certificate,
    [string]$PrivateKey,
    [ValidateRange(1, 65535)][int]$McpPort = 18888,
    [string]$PlayerExecutable,
    [switch]$UpdateMcpToken
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$node = Join-Path $root 'runtime/node.exe'
if (!(Test-Path -LiteralPath $node -PathType Leaf)) { $node = (Get-Command node.exe).Source }
$config = Join-Path $root 'src/config.js'
$data = Join-Path $env:LOCALAPPDATA 'YesPlayMusic-Remote'
if (!$BindAddress) {
    Get-NetIPAddress -AddressFamily IPv4 | Format-Table InterfaceAlias, IPAddress | Out-Host
    $BindAddress = Read-Host '选定局域网网卡的 IPv4 地址'
}
if (!(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $BindAddress -ErrorAction SilentlyContinue)) {
    throw '所选 IPv4 地址不属于本机网卡。'
}
if (!$Origin) { $Origin = Read-Host 'HTTPS 地址，例如 https://192.168.1.10:3888' }
if (!$Certificate) { $Certificate = Read-Host '证书 PEM 的路径' }
if (!$PrivateKey) { $PrivateKey = Read-Host '私钥 PEM 的路径' }
$Certificate = (Resolve-Path -LiteralPath $Certificate).Path
$PrivateKey = (Resolve-Path -LiteralPath $PrivateKey).Path
$first = !(Test-Path -LiteralPath (Join-Path $data 'auth.json') -PathType Leaf)

function Read-Secret([string]$Prompt) {
    $secret = Read-Host $Prompt -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

try {
    if ($first) { $env:YPM_ADMIN_KEY = Read-Secret '启用密钥，至少 12 个字符' }
    if ($first -or $UpdateMcpToken) { $env:YPM_ADMIN_MCP_TOKEN = Read-Secret 'MCP Token，未启用时按 Enter' }
    $env:YPM_REMOTE_DATA_DIR = $data
    & $node $config init $Origin $BindAddress $Certificate $PrivateKey $McpPort
    if ($LASTEXITCODE -ne 0) { throw '配置未通过验证。' }
} finally {
    Remove-Item Env:YPM_ADMIN_KEY, Env:YPM_ADMIN_MCP_TOKEN, Env:YPM_REMOTE_DATA_DIR -ErrorAction SilentlyContinue
}

& (Join-Path $PSScriptRoot 'startup.ps1') -PlayerExecutable $PlayerExecutable
Write-Host '如需跨设备访问，请在管理员 PowerShell 中运行 firewall.ps1。'
