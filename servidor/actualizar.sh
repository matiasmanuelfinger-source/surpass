#!/bin/sh
# Pasa SurPass a la última versión de main: hace una copia de la base, baja el código nuevo y
# vuelve a arrancar. Las migraciones de la base se aplican solas al arrancar.
set -eu
. "$(dirname "$0")/comun.sh"

comprobar_docker
comprobar_instalado

echo 'Copia de la base antes de actualizar...'
sh "$SERVIDOR/copia.sh" antes-de-actualizar

cd "$SERVIDOR/.."
if ! git pull --ff-only; then
  echo 'No se pudo bajar la versión nueva (git pull). No se cambió nada.'
  exit 1
fi

echo 'Arrancando la versión nueva...'
if ! compose up -d --build --wait; then
  echo ''
  echo 'La versión nueva no arrancó. La copia de recién está en servidor/copias.'
  echo 'Copiá el texto de arriba y mandalo a soporte.'
  exit 1
fi
docker image prune -f >/dev/null 2>&1 || true
echo 'Listo: SurPass quedó actualizado.'
