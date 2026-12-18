# Detiene SurPass. Los datos quedan guardados y vuelven al iniciar de nuevo.
. (Join-Path $PSScriptRoot 'comun.ps1')

if (-not (Test-Docker)) { exit 1 }
Invoke-Compose stop
if ($LASTEXITCODE -ne 0) { exit 1 }
Write-Host 'SurPass quedo detenido. Los datos siguen guardados.'
