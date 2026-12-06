[CmdletBinding()]
param(
    [string]$BindAddress,
    [ValidateRange(1, 65535)][int]$Port,
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$ruleName = 'YesPlayMusic-Remote-HTTPS'
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '请使用管理员 PowerShell。' }
$old = Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
if ($Remove) {
    if ($old) { $old | Remove-NetFirewallRule }
    return
}
if (!$BindAddress -or !$Port) { throw '请指定与配置一致的 -BindAddress 和 -Port。' }
$network = Get-NetIPAddress -AddressFamily IPv4 -IPAddress $BindAddress
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$node = Join-Path $root 'runtime/node.exe'
if (!(Test-Path -LiteralPath $node -PathType Leaf)) { $node = (Get-Command node.exe).Source }
$profile = Get-NetConnectionProfile -InterfaceIndex $network.InterfaceIndex
if ($profile.NetworkCategory -ne 'Private') { throw '只为当前选定的 Windows 专用网络接口放行。' }
$rule = @{
    Name = $ruleName; DisplayName = 'YesPlayMusic-Remote HTTPS'; Direction = 'Inbound'
    Protocol = 'TCP'; LocalPort = $Port; LocalAddress = $BindAddress; RemoteAddress = 'LocalSubnet'
    InterfaceAlias = $network.InterfaceAlias; Profile = 'Private'; Action = 'Allow'; Program = $node
}
if ($old) { $old | Remove-NetFirewallRule }
New-NetFirewallRule @rule | Out-Null
