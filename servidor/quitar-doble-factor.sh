#!/bin/sh
# Quita el doble factor de una cuenta, por ejemplo la del super administrador que perdió el
# teléfono y sus códigos de recuperación. Cierra todas las sesiones de esa cuenta; al ingresar
# de nuevo, SurPass pide activarlo otra vez.
set -eu
. "$(dirname "$0")/comun.sh"

comprobar_docker
comprobar_instalado

if [ -z "${CUENTA:-}" ]; then printf 'Correo de la cuenta: '; read -r CUENTA; fi
export CUENTA

if ! compose exec -T -e CUENTA api node dist/cli/reset-second-factor.js; then
  echo 'No se quitó el doble factor. El motivo está en la línea de arriba.'
  exit 1
fi
echo 'Listo. Esa cuenta ingresa con su contraseña y activa el doble factor de nuevo.'
