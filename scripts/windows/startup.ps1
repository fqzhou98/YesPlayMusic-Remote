[CmdletBinding()]
param([string]$PlayerExecutable)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$node = Join-Path $root 'runtime/node.exe'
if (!(Test-Path -LiteralPath $node -PathType Leaf)) { $node = (Get-Command node.exe).Source }
$node = (Resolve-Path -LiteralPath $node).Path
$main = (Resolve-Path -LiteralPath (Join-Path $root 'src/main.js')).Path
$data = Join-Path $env:LOCALAPPDATA 'YesPlayMusic-Remote'
if (!(Test-Path -LiteralPath (Join-Path $data 'config.json') -PathType Leaf)) {
    throw '尚未初始化。请先从安装目录运行 setup.ps1。'
}

$player = $null
if ($PlayerExecutable) {
    $player = Get-Item -LiteralPath $PlayerExecutable
    if ($player.PSIsContainer -or $player.Name -ine 'YesPlayMusic.exe') {
        throw '请指定 YesPlayMusic.exe 的完整路径。'
    }
}
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$logon = New-ScheduledTaskTrigger -AtLogOn -User $account
$recovery = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(2)) -RepetitionInterval ([TimeSpan]::FromMinutes(2))
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval ([TimeSpan]::FromMinutes(1)) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

# Windows Script Host launches Node without a console window and waits for its exit.
$wscript = (Resolve-Path -LiteralPath (Join-Path $env:WINDIR 'System32/wscript.exe')).Path
$launcher = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'launch-hidden.js')).Path
$arguments = '//B //Nologo //E:JScript "{0}" "{1}" "{2}"' -f $launcher, $node, $main
$action = New-ScheduledTaskAction -Execute $wscript -Argument $arguments -WorkingDirectory $root
$name = 'YesPlayMusic-Remote'
$existing = Get-ScheduledTask -TaskName $name -TaskPath '\' -ErrorAction SilentlyContinue
if ($existing) {
    $wasRunning = $existing.State -eq 'Running'
    Disable-ScheduledTask -InputObject $existing | Out-Null
    if ($wasRunning) { Stop-ScheduledTask -InputObject $existing }
}
Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $action -Trigger @($logon,$recovery) `
    -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name -TaskPath '\'
Write-Host "控制服务已登记登录启动和两分钟恢复触发器。日志位于 $data\service.log"

if ($player) {
    $playerAction = New-ScheduledTaskAction -Execute $player.FullName -WorkingDirectory $player.DirectoryName
    $playerSettings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $playerName = 'YesPlayMusic-Remote-Player'
    Register-ScheduledTask -TaskName $playerName -TaskPath '\' -Action $playerAction -Trigger $logon `
        -Principal $principal -Settings $playerSettings -Force | Out-Null
    $running = Get-Process -Name 'YesPlayMusic' -ErrorAction SilentlyContinue | Where-Object Path -EQ $player.FullName
    if (!$running) { Start-ScheduledTask -TaskName $playerName -TaskPath '\' }
    Write-Host 'YesPlayMusic 已登记登录启动。'
}
