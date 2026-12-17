# QuoteDesk owner access. Never opens a public endpoint or changes Tailscale policy.
[CmdletBinding()]
param(
    [ValidateSet('Prepare', 'Run', 'Status', 'Stop')]
    [string]$Mode = 'Status'
)
$ErrorActionPreference = 'Stop'
$state = Join-Path $PSScriptRoot '.link-state'
$sealed = Join-Path $state 'identity.dpapi'
$stop = Join-Path $state 'stop'
$pair = Join-Path $PSScriptRoot 'android\src\main\assets\link.json'
$gateway = Join-Path $PSScriptRoot 'private-link.cjs'
$utf8 = [Text.UTF8Encoding]::new($false)
if ($Mode -eq 'Stop') {
    if (Test-Path $state) { [IO.File]::WriteAllText($stop, 'Stop', $utf8) }
    Write-Output 'Private link stop requested. The desktop app is not stopped.'
    return
}
$node = (Get-Command node.exe -CommandType Application).Source
if ($Mode -eq 'Status') {
    & $node $gateway status
    if ($LASTEXITCODE -ne 0) { throw 'No verified connection to the private link.' }
    return
}
Add-Type -AssemblyName System.Security
$ts = (Get-Command tailscale.exe -CommandType Application).Source
$mesh = & $ts status --json --peers=false | ConvertFrom-Json
$ip = @($mesh.TailscaleIPs | Where-Object { $_ -match '^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.' })[0]
$dns = $mesh.Self.DNSName.TrimEnd('.').ToLowerInvariant()
$owner = [string]$mesh.Self.UserID
if (-not $ip -or $mesh.BackendState -ne 'Running' -or $owner -notmatch '^[1-9]\d+$' -or
    $dns -notmatch '^[a-z0-9-]+\.[a-z0-9.-]+\.ts\.net$' -or $mesh.Self.Tags) {
    throw 'Connect an untagged personal Tailscale device with MagicDNS first.'
}
$origin = "https://${dns}:8443"
function New-SigningRequest([string]$subject, $key) {
    return [Security.Cryptography.X509Certificates.CertificateRequest]::new(
        "CN=$subject", $key, [Security.Cryptography.HashAlgorithmName]::SHA256,
        [Security.Cryptography.RSASignaturePadding]::Pkcs1
    )
}
function Save-Identity {
    $issuerKey = [Security.Cryptography.RSACng]::new(3072)
    $serverKey = [Security.Cryptography.RSACng]::new(2048)
    try {
        $from = [DateTimeOffset]::UtcNow.AddMinutes(-5)
        $issuerRequest = New-SigningRequest 'QuoteDesk owner link' $issuerKey
        $issuerRequest.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true, $true, 0, $true))
        $issuerRequest.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new('KeyCertSign, CrlSign', $true))
        $issuer = $issuerRequest.CreateSelfSigned($from, $from.AddDays(366))
        $leafRequest = New-SigningRequest $dns $serverKey
        $names = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
        $names.AddDnsName($dns)
        $names.AddIpAddress([Net.IPAddress]::Parse($ip))
        $leafRequest.CertificateExtensions.Add($names.Build())
        $leafRequest.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false, $false, 0, $true))
        $leafRequest.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new('DigitalSignature, KeyEncipherment', $true))
        $usage = [Security.Cryptography.OidCollection]::new()
        [void]$usage.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
        $leafRequest.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($usage, $false))
        $leaf = $leafRequest.Create($issuer, $from, $from.AddDays(365), [Guid]::NewGuid().ToByteArray())
        $root = [Convert]::ToBase64String($issuer.RawData)
        $public = @{ origin = $origin; root = $root; expires = $leaf.NotAfter.ToUniversalTime().ToString('o') }
        $der = $serverKey.Key.Export([Security.Cryptography.CngKeyBlobFormat]::Pkcs8PrivateBlob)
        $identity = @{
            origin = $origin
            root = $root
            owner = $owner
            key = [Convert]::ToBase64String($der)
            leaf = [Convert]::ToBase64String($leaf.RawData)
        }
        $bytes = $utf8.GetBytes(($identity | ConvertTo-Json -Compress))
        $encrypted = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser')
        [void][IO.Directory]::CreateDirectory($state)
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($pair))
        [IO.File]::WriteAllBytes($sealed, $encrypted)
        [IO.File]::WriteAllText($pair, ($public | ConvertTo-Json -Compress), $utf8)
    } finally {
        if ($bytes) { [Array]::Clear($bytes, 0, $bytes.Length) }
        if ($der) { [Array]::Clear($der, 0, $der.Length) }
        if ($issuer) { $issuer.Dispose() }
        if ($leaf) { $leaf.Dispose() }
        $serverKey.Dispose()
        $issuerKey.Dispose()
    }
}
if ($Mode -eq 'Prepare' -and -not (Test-Path $sealed) -and -not (Test-Path $pair)) {
    Save-Identity
}
if (-not (Test-Path $sealed) -or -not (Test-Path $pair)) {
    throw 'Pairing incomplete. For a new PC, prepare a separate owner build before use.'
}
$pairing = Get-Content -LiteralPath $pair -Raw | ConvertFrom-Json
if ($origin -ne $pairing.origin -or [DateTimeOffset]::Parse($pairing.expires) -le [DateTimeOffset]::UtcNow) {
    throw 'Pairing changed or expired. The private link and both apps must be paired together again.'
}
if ($Mode -eq 'Prepare') {
    Write-Output "Pairing prepared for the owner apps. Valid to $($pairing.expires)"
    return
}
$listen = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 4000 -State Listen)
if ($listen.Count -ne 1) { throw 'Start the QuoteDesk loopback server first.' }
$backend = Get-Process -Id $listen[0].OwningProcess
if ($backend.ProcessName -ne 'node') { throw 'Expecting the QuoteDesk Node server on loopback.' }
$clear = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($sealed), $null, 'CurrentUser')
try {
    $tls = $utf8.GetString($clear) | ConvertFrom-Json
    if ($tls.owner -ne $owner -or $tls.origin -ne $origin -or $tls.root -cne $pairing.root) {
        throw 'Re-pairing required: Tailscale owner or endpoint changed.'
    }
    $inputData = @{ tls = $tls; tailscale = $ts; ip = $ip; backend = $backend.Id }
    $launch = [Diagnostics.ProcessStartInfo]::new()
    $launch.FileName = $node
    $launch.Arguments = '"' + $gateway + '" run'
    $launch.WorkingDirectory = $PSScriptRoot
    $launch.UseShellExecute = $false
    $launch.RedirectStandardInput = $true
    $launch.CreateNoWindow = $true
    $launch.EnvironmentVariables.Clear()
    foreach ($key in @('SystemRoot','WINDIR','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','ProgramData')) {
        $launch.EnvironmentVariables[$key] = [Environment]::GetEnvironmentVariable($key)
    }
    if (Test-Path $stop) { [IO.File]::Delete($stop) }
    $process = [Diagnostics.Process]::Start($launch)
    $buffer = $utf8.GetBytes(($inputData | ConvertTo-Json -Depth 4 -Compress))
    $process.StandardInput.BaseStream.Write($buffer, 0, $buffer.Length)
    $process.StandardInput.Close()
    [Array]::Clear($buffer, 0, $buffer.Length)
    Start-Sleep -Seconds 2
    if ($process.HasExited) { throw 'The private link did not start. Check the desktop server and pairing.' }
    Write-Output "Owner app endpoint: $origin (private only; up to 8 hours)."
} finally {
    [Array]::Clear($clear, 0, $clear.Length)
}
