param(
    [Parameter(Mandatory)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId,
    [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA 'Cuelensa\PrivateLens'),
    [switch]$BuildOnly
)
$ErrorActionPreference = 'Stop'
$nativeName = 'ai.cuelensa.private_lens'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { throw 'The Windows .NET Framework C# compiler was not found.' }
New-Item -ItemType Directory -Path $InstallDirectory -Force | Out-Null
$binary = Join-Path $InstallDirectory 'PrivateLens.exe'
& $compiler /nologo /target:winexe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "/out:$binary" (Join-Path $PSScriptRoot 'PrivateLens.cs')
if ($LASTEXITCODE) { throw 'Private Lens compilation failed.' }
if (-not $BuildOnly) {
    $manifest = Join-Path $InstallDirectory 'native-host.json'
    @{ name = $nativeName; description = 'Cuelensa Private Lens'; path = $binary
        type = 'stdio'; allowed_origins = @("chrome-extension://$ExtensionId/") } |
        ConvertTo-Json | Set-Content -LiteralPath $manifest -Encoding ascii
    $registryKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$nativeName"
    New-Item -Path $registryKey -Force | Out-Null
    Set-Item -LiteralPath $registryKey -Value $manifest
}
$binary
