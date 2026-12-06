[CmdletBinding()]
param([Parameter(Mandatory)][string]$NodeZip,
      [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$NodeSha256)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$nodeArchive = Get-Item -LiteralPath $NodeZip
if ((Get-FileHash -LiteralPath $nodeArchive.FullName -Algorithm SHA256).Hash -ne $NodeSha256) {
    throw 'Node.js ZIP 的 SHA-256 校验失败。'
}
if ($nodeArchive.Name -notmatch '^node-v24\.\d+\.\d+-win-(x64|arm64)\.zip$') { throw '请提供 Node.js 24 Windows ZIP。' }
$arch = $Matches[1]
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Path $dist -Force | Out-Null
$staging = Join-Path $dist ('package-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $staging | Out-Null
$unpacked = Join-Path $staging 'node'
Expand-Archive -LiteralPath $nodeArchive.FullName -DestinationPath $unpacked
$nodeFolder = Join-Path $unpacked $nodeArchive.BaseName
$app = Join-Path $staging 'YesPlayMusic-Remote'
$runtime = Join-Path $app 'runtime'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
foreach ($name in @('node.exe', 'LICENSE')) {
    Copy-Item -LiteralPath (Join-Path $nodeFolder $name) -Destination $runtime
}
foreach ($name in @('src', 'public', 'scripts', 'README.md', 'package.json', 'package-lock.json')) {
    Copy-Item -LiteralPath (Join-Path $root $name) -Destination $app -Recurse
}
& npm.cmd ci --prefix $app --omit=dev --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw '运行时依赖安装失败。' }
$version = (Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version
$zip = Join-Path $dist "YesPlayMusic-Remote-$version-win-$arch.zip"
Compress-Archive -LiteralPath $app -DestinationPath $zip -Force
$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath ($zip + '.sha256') -Encoding ascii -Value "$hash *$(Split-Path -Leaf $zip)"
Write-Output $zip
