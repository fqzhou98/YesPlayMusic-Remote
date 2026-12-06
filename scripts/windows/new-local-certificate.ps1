#Requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Address,
    [string]$OutputDirectory = (Join-Path $env:LOCALAPPDATA 'YesPlayMusic-Remote\tls'),
    [switch]$TrustCurrentUser
)

$ErrorActionPreference = 'Stop'
$ip = $null
$isIp = [Net.IPAddress]::TryParse($Address, [ref]$ip)
if (($isIp -and $ip.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork) -or
    (!$isIp -and [Uri]::CheckHostName($Address) -ne [UriHostNameType]::Dns)) {
    throw '请填写局域网 IPv4 地址或主机名，不含协议、端口和路径。'
}

$directory = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
$publicCa = Join-Path $directory 'YesPlayMusic-Remote-A-CA.cer'
$chain = Join-Path $directory 'server-chain.pem'
$key = Join-Path $directory 'server-key.pem'
foreach ($file in @($publicCa,$chain,$key)) {
    if (Test-Path -LiteralPath $file) { throw "证书文件已存在：$file。需要续期时请选用新的输出目录。" }
}
New-Item -ItemType Directory -Path $directory -Force | Out-Null

$rsa = [Security.Cryptography.RSA]::Create(3072)
$leafKey = [Security.Cryptography.RSA]::Create(2048)
$ca = $null
$leaf = $null
try {
    $sha = [Security.Cryptography.HashAlgorithmName]::SHA256
    $padding = [Security.Cryptography.RSASignaturePadding]::Pkcs1
    $root = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
        "CN=YesPlayMusic-Remote Local CA ($Address)", $rsa, $sha, $padding)
    $root.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true,$true,0,$true))
    $rootUsage = [Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyCertSign -bor
        [Security.Cryptography.X509Certificates.X509KeyUsageFlags]::CrlSign
    $root.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($rootUsage,$true))

    $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new("CN=$Address", $leafKey, $sha, $padding)
    $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false,$false,0,$true))
    $usage = [Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature -bor
        [Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyEncipherment
    $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($usage,$true))
    $enhanced = [Security.Cryptography.OidCollection]::new()
    [void]$enhanced.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
    $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($enhanced,$false))
    $san = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
    if ($isIp) { $san.AddIpAddress($ip) } else { $san.AddDnsName($Address) }
    $request.CertificateExtensions.Add($san.Build())
    $now = [DateTimeOffset]::UtcNow
    $ca = $root.CreateSelfSigned($now.AddMinutes(-10), $now.AddYears(3))
    $leaf = $request.Create($ca, $now.AddMinutes(-5), $now.AddDays(365), [Security.Cryptography.RandomNumberGenerator]::GetBytes(16))
    [IO.File]::WriteAllBytes($publicCa, $ca.RawData)
    [IO.File]::WriteAllText($chain, $leaf.ExportCertificatePem() + "`n" + $ca.ExportCertificatePem() + "`n")
    [IO.File]::WriteAllText($key, $leafKey.ExportPkcs8PrivateKeyPem())
    if ($TrustCurrentUser) {
        Import-Certificate -FilePath $publicCa -CertStoreLocation 'Cert:\CurrentUser\Root' | Out-Null
    }
} finally {
    if ($leaf) { $leaf.Dispose() }
    if ($ca) { $ca.Dispose() }
    $leafKey.Dispose()
    $rsa.Dispose()
}

Write-Host "公开证书：$publicCa"
Write-Host "HTTPS 证书：$chain"
Write-Host "HTTPS 私钥：$key"
