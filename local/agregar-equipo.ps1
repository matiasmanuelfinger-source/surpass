# Suma un equipo del acceso (camara, facial, lector o rele Shelly) al agente del barrio.
# Pide la clave que muestra SurPass al dar de alta el equipo en Equipos (se ve una sola vez) y la
# guarda en local\agente\claves.txt. El agente la toma solo en unos segundos.
. (Join-Path $PSScriptRoot 'comun.ps1')

$carpeta = Join-Path $PSScriptRoot 'agente'
$archivo = Join-Path $carpeta 'claves.txt'
if (-not (Test-Path $carpeta)) { New-Item -ItemType Directory -Path $carpeta | Out-Null }
if (-not (Test-Path $archivo)) {
    [System.IO.File]::WriteAllLines($archivo, @('# Claves de los equipos del acceso, una por renglon. No compartir.'))
}

$clave = (Read-Host 'Pega la clave del equipo (empieza con sp.)').Trim()
if ($clave -notmatch '^sp\.[0-9a-f-]{36}\.[0-9a-f-]{36}\.[A-Za-z0-9_-]+$') {
    Write-Host 'Eso no parece una clave de equipo de SurPass. Copiala de nuevo desde Equipos.'
    exit 1
}
$actuales = Get-Content $archivo
$equipo = $clave.Split('.')[2]
# Si el equipo ya estaba (por ejemplo, se le genero una clave nueva), se cambia la vieja.
$quedan = @($actuales | Where-Object { $_ -notmatch "^sp\.[0-9a-f-]{36}\.$equipo\." })
[System.IO.File]::WriteAllLines($archivo, $quedan + $clave)
Write-Host 'Listo: el agente toma el equipo en unos segundos.'

if (Test-Docker) {
    Start-Sleep -Seconds 15
    Write-Host ''
    Invoke-Compose exec -T agente cat /datos/direcciones-para-los-equipos.txt
}
