# Crea el primer usuario de SurPass (super administrador). SurPass tiene que estar andando.
# La contrasena se escribe aca, en tu PC, y no se muestra en pantalla.
. (Join-Path $PSScriptRoot 'comun.ps1')

if (-not (Test-Docker)) { exit 1 }
if (-not (Test-Path $EnvFile)) {
    Write-Host 'Primero arranca SurPass con iniciar.'
    exit 1
}

# En una instalacion automatizada los datos llegan por variables de entorno; si no, se preguntan.
if (-not $env:SUPER_ADMIN_EMAIL) { $env:SUPER_ADMIN_EMAIL = Read-Host 'Correo' }
if (-not $env:SUPER_ADMIN_NAME) { $env:SUPER_ADMIN_NAME = Read-Host 'Nombre y apellido' }
if (-not $env:SUPER_ADMIN_PASSWORD) {
    $segura = Read-Host 'Contrasena (12 caracteres o mas)' -AsSecureString
    $env:SUPER_ADMIN_PASSWORD = [System.Net.NetworkCredential]::new('', $segura).Password
}

# "-e NOMBRE" sin valor pasa la variable tal cual: la contrasena no queda escrita en el comando.
Invoke-Compose exec -T -e SUPER_ADMIN_EMAIL -e SUPER_ADMIN_NAME -e SUPER_ADMIN_PASSWORD api node dist/cli/create-super-admin.js
$resultado = $LASTEXITCODE
$env:SUPER_ADMIN_PASSWORD = $null

if ($resultado -ne 0) {
    Write-Host 'No se creo el usuario. El motivo esta en la linea de arriba.'
    exit 1
}
Write-Host 'Listo. Ya podes ingresar a SurPass con ese correo y esa contrasena.'
