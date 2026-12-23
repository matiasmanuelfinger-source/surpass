#!/bin/sh
# Crea el primer usuario de SurPass (super administrador). SurPass tiene que estar andando.
# La contraseña no se muestra mientras se escribe.
set -eu
. "$(dirname "$0")/comun.sh"

comprobar_docker
comprobar_instalado

if [ -z "${SUPER_ADMIN_EMAIL:-}" ]; then printf 'Correo: '; read -r SUPER_ADMIN_EMAIL; fi
if [ -z "${SUPER_ADMIN_NAME:-}" ]; then printf 'Nombre y apellido: '; read -r SUPER_ADMIN_NAME; fi
if [ -z "${SUPER_ADMIN_PASSWORD:-}" ]; then
  printf 'Contraseña (12 caracteres o más): '
  stty -echo 2>/dev/null || true
  read -r SUPER_ADMIN_PASSWORD
  stty echo 2>/dev/null || true
  echo ''
fi
export SUPER_ADMIN_EMAIL SUPER_ADMIN_NAME SUPER_ADMIN_PASSWORD

# "-e NOMBRE" sin valor pasa la variable tal cual: la contraseña no queda escrita en el comando.
if ! compose exec -T -e SUPER_ADMIN_EMAIL -e SUPER_ADMIN_NAME -e SUPER_ADMIN_PASSWORD api node dist/cli/create-super-admin.js; then
  echo 'No se creó el usuario. El motivo está en la línea de arriba.'
  exit 1
fi
echo 'Listo. Ya podés ingresar a SurPass con ese correo y esa contraseña.'
