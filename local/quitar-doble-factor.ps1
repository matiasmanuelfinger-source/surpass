# Quita el doble factor de una cuenta, por ejemplo la del super administrador que perdio el
# telefono y sus codigos de recuperacion. SurPass tiene que estar andando.
# Cierra todas las sesiones de esa cuenta; al ingresar de nuevo, la app pide activarlo otra vez.
. (Join-Path $PSScriptRoot 'comun.ps1')

if (-not (Test-Docker)) { exit 1 }
if (-not (Test-Path $EnvFile)) {
    Write-Host 'Primero arranca SurPass con iniciar.'
    exit 1
}

if (-not $env:CUENTA) { $env:CUENTA = Read-Host 'Correo de la cuenta' }

Invoke-Compose exec -T -e CUENTA api node dist/cli/reset-second-factor.js
$resultado = $LASTEXITCODE
$env:CUENTA = $null

if ($resultado -ne 0) {
    Write-Host 'No se quito el doble factor. El motivo esta en la linea de arriba.'
    exit 1
}
Write-Host 'Listo. Esa cuenta ingresa con su contrasena y activa el doble factor de nuevo.'
