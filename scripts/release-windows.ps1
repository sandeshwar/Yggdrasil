# Only for a disposable GitHub-hosted Windows runner with a dedicated signing certificate.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_REF -ne 'refs/heads/main' -or $env:GITHUB_REF_PROTECTED -ne 'true') {
    throw 'Use the protected release workflow.'
}
if ($env:WINDOWS_THUMBPRINT -notmatch '^[A-Fa-f0-9]{40}$') { throw 'Missing certificate thumbprint.' }
$executable = Join-Path $env:DESKTOP 'Yggdrasil.exe'
$tool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
    Sort-Object FullName -Descending | Select-Object -First 1
if (-not $tool) { throw 'Windows SDK SignTool is required.' }
$temporary = Join-Path $env:RUNNER_TEMP ([System.IO.Path]::GetRandomFileName() + '.pfx')
$imported = @()
try {
    [System.IO.File]::WriteAllBytes($temporary, [Convert]::FromBase64String($env:WINDOWS_PFX_BASE64))
    $password = ConvertTo-SecureString $env:WINDOWS_PFX_PASSWORD -AsPlainText -Force
    Remove-Item Env:WINDOWS_PFX_BASE64, Env:WINDOWS_PFX_PASSWORD
    $imported = @(Import-PfxCertificate -FilePath $temporary -CertStoreLocation Cert:\CurrentUser\My -Password $password)
    if (-not ($imported | Where-Object { $_.HasPrivateKey -and $_.Thumbprint -eq $env:WINDOWS_THUMBPRINT })) {
        throw 'Unexpected certificate.'
    }
    & $tool.FullName sign /sha1 $env:WINDOWS_THUMBPRINT /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 $executable
    if ($LASTEXITCODE -ne 0) { throw 'Authenticode signing failed.' }
    & $tool.FullName verify /pa /tw $executable
    if ($LASTEXITCODE -ne 0) { throw 'Authenticode verification failed.' }
    $signature = Get-AuthenticodeSignature -FilePath $executable
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $env:WINDOWS_THUMBPRINT -or
        -not $signature.TimeStamperCertificate) { throw 'Invalid Authenticode signature or timestamp.' }
} finally {
    Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
    foreach ($certificate in $imported) {
        if ($certificate.HasPrivateKey) {
            Remove-Item -LiteralPath ("Cert:\CurrentUser\My\" + $certificate.Thumbprint) -DeleteKey -Force
        }
    }
}
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    (Resolve-Path $env:DESKTOP).Path, [System.IO.Path]::GetFullPath($env:ARCHIVE),
    [System.IO.Compression.CompressionLevel]::Optimal, $true
)
