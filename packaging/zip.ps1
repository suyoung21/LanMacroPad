param(
    [Parameter(Mandatory = $true)][string]$Source,
    [Parameter(Mandatory = $true)][string]$Destination
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

if (-not (Test-Path -LiteralPath $Source)) {
    Write-Error "source not found: $Source"
    exit 1
}
if (Test-Path -LiteralPath $Destination) {
    Remove-Item -LiteralPath $Destination -Force
}

Compress-Archive -Path $Source -DestinationPath $Destination -CompressionLevel Optimal -Force

$size = (Get-Item -LiteralPath $Destination).Length
Write-Output ("archive ok: {0} bytes" -f $size)
exit 0
