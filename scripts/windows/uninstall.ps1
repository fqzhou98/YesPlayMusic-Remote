[CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'High')]
param([switch]$PurgeData)
$ErrorActionPreference = 'Stop'
$task = Get-ScheduledTask -TaskName 'YesPlayMusic-Remote' -ErrorAction SilentlyContinue
if ($task -and $PSCmdlet.ShouldProcess($task.TaskName, '移除登录任务')) {
    Disable-ScheduledTask -InputObject $task | Out-Null
    if ($task.State -eq 'Running') { Stop-ScheduledTask -InputObject $task }
    Unregister-ScheduledTask -InputObject $task -Confirm:$false
}
$playerTask = Get-ScheduledTask -TaskName 'YesPlayMusic-Remote-Player' -TaskPath '\' -ErrorAction SilentlyContinue
if ($playerTask -and $PSCmdlet.ShouldProcess($playerTask.TaskName, '移除播放器登录任务')) {
    Unregister-ScheduledTask -InputObject $playerTask -Confirm:$false
}
if ($PurgeData) {
    if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { throw 'LOCALAPPDATA 未设置。' }
    $parent = (Resolve-Path -LiteralPath $env:LOCALAPPDATA).Path
    $candidate = Join-Path $parent 'YesPlayMusic-Remote'
    if (Test-Path -LiteralPath $candidate) {
        $item = Get-Item -LiteralPath $candidate -Force
        if ($item.FullName -ne $candidate -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw '数据目录路径与预期不一致。'
        }
        if ($PSCmdlet.ShouldProcess($item.FullName, '删除配置、授权和日志')) {
            Remove-Item -LiteralPath $item.FullName -Recurse -Force -Confirm:$false
        }
    }
}
Write-Host '若配置过防火墙，请使用管理员 PowerShell 运行 firewall.ps1 -Remove。'
