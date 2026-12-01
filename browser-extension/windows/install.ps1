param(
    [Parameter(Mandatory)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId,
    [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA 'Cuelensa\PrivateLens'),
    [switch]$BuildOnly,
    [switch]$SmokeTest
)
$ErrorActionPreference = 'Stop'
$nativeName = 'ai.cuelensa.private_lens'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { throw 'The Windows .NET Framework C# compiler was not found.' }
$InstallDirectory = (New-Item -ItemType Directory -Path $InstallDirectory -Force).FullName
$binary = Join-Path $InstallDirectory 'PrivateLens.exe'
if ($SmokeTest -and -not $BuildOnly) { throw 'Smoke test builds cannot be registered with Chrome.' }
$defines = @()
if ($SmokeTest) { $defines += '/define:SMOKE_TEST' }
& $compiler /nologo /target:winexe @defines /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "/out:$binary" (Join-Path $PSScriptRoot 'PrivateLens.cs')
if ($LASTEXITCODE) { throw 'Private Lens compilation failed.' }
if (-not $BuildOnly) {
    $manifest = Join-Path $InstallDirectory 'native-host.json'
    $json = @{ name = $nativeName; description = 'Cuelensa Private Lens'; path = $binary
        type = 'stdio'; allowed_origins = @("chrome-extension://$ExtensionId/") } | ConvertTo-Json
    # UTF-8 without a byte order mark: Chrome reads this file, and the install path may not be plain ASCII.
    [IO.File]::WriteAllText($manifest, $json, [Text.UTF8Encoding]::new($false))
    $registryKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$nativeName"
    New-Item -Path $registryKey -Force | Out-Null
    Set-Item -LiteralPath $registryKey -Value $manifest
}
$binary
