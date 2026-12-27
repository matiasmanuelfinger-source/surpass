# Arranca SurPass en esta PC: base de datos, API, panel web y agente del barrio.
# La primera vez genera las claves internas de la instalacion y tarda varios minutos.
. (Join-Path $PSScriptRoot 'comun.ps1')

if (-not (Test-Docker)) { exit 1 }

function New-Secreto {
    $bytes = New-Object byte[] 32
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    return -join ($bytes | ForEach-Object { $_.ToString('x2') })
}

if (-not (Test-Path $EnvFile)) {
    Write-Host 'Primera vez: generando las claves internas de esta instalacion...'
    $lineas = @(
        '# Claves internas de esta instalacion de SurPass. No compartir ni borrar:',
        '# sin este archivo no se puede volver a abrir la base de datos.',
        "POSTGRES_PASSWORD=$(New-Secreto)",
        "SURPASS_OWNER_PASSWORD=$(New-Secreto)",
        "SURPASS_API_PASSWORD=$(New-Secreto)",
        "JWT_SECRET=$(New-Secreto)",
        'SURPASS_PORT=8080'
    )
    try {
        # WriteAllLines escribe UTF-8 sin marca inicial, que es lo que Docker espera.
        [System.IO.File]::WriteAllLines($EnvFile, $lineas)
    }
    catch {
        Write-Host "No pude escribir $EnvFile. Revisa que la carpeta no sea de solo lectura."
        exit 1
    }
}

# El agente del barrio lee las claves de los equipos de esta carpeta.
$agente = Join-Path $PSScriptRoot 'agente'
if (-not (Test-Path $agente)) { New-Item -ItemType Directory -Path $agente | Out-Null }
$claves = Join-Path $agente 'claves.txt'
if (-not (Test-Path $claves)) {
    [System.IO.File]::WriteAllLines($claves, @('# Claves de los equipos del acceso, una por renglon. Se cargan con agregar-equipo.'))
}

Write-Host 'Preparando y arrancando SurPass (la primera vez puede tardar varios minutos)...'
Invoke-Compose up -d --build --wait
if ($LASTEXITCODE -ne 0) {
    Write-Host ''
    Write-Host 'SurPass no pudo arrancar. Copia el texto de arriba y envialo a soporte.'
    exit 1
}

$puerto = '8080'
foreach ($linea in Get-Content $EnvFile) {
    if ($linea -like 'SURPASS_PORT=*') { $puerto = $linea.Substring('SURPASS_PORT='.Length) }
}
Write-Host ''
Write-Host "SurPass esta andando. Abrilo en el navegador: http://localhost:$puerto"
Write-Host 'Si es la primera vez, crea tu usuario con crear-administrador.'
