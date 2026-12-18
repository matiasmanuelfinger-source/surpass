# Partes compartidas por los scripts de la instalacion local.
# Sin acentos a proposito: la consola de Windows no siempre los muestra bien.

$script:Raiz = Split-Path -Parent $PSScriptRoot
$script:EnvFile = Join-Path $PSScriptRoot '.env'
$script:ComposeFile = Join-Path $script:Raiz 'docker-compose.local.yml'

# Los programas externos avisan por la salida de errores aunque todo ande bien: no se corta
# por eso, se mira el codigo de salida de cada uno.
$ErrorActionPreference = 'Continue'

function Test-Docker {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        Write-Host 'No encuentro Docker. Instala Docker Desktop (https://www.docker.com/products/docker-desktop/) y volve a intentar.'
        return $false
    }
    docker info 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'Docker no esta andando. Abri Docker Desktop, espera a que diga "Engine running" y volve a intentar.'
        return $false
    }
    return $true
}

function Invoke-Compose {
    docker compose --env-file $script:EnvFile -f $script:ComposeFile @args
}
