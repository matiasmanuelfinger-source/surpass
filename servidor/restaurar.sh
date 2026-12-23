#!/bin/sh
# Vuelve la base al estado de una copia. Todo lo que se cargó después de esa copia se pierde.
#   sh servidor/restaurar.sh servidor/copias/surpass-2027-01-15.dump
set -eu
. "$(dirname "$0")/comun.sh"

comprobar_docker
comprobar_instalado

archivo=${1:-}
if [ -z "$archivo" ] || [ ! -f "$archivo" ]; then
  echo 'Indicá la copia a recuperar, por ejemplo:'
  echo '  sh servidor/restaurar.sh servidor/copias/surpass-2027-01-15.dump'
  echo 'Copias disponibles:'
  ls -1 "$SERVIDOR/copias" 2>/dev/null | grep '\.dump$' || echo '  (ninguna)'
  exit 1
fi

echo "Se va a volver la base al estado de $(basename "$archivo")."
echo 'Todo lo que se cargó en SurPass después de esa copia se pierde.'
if [ "${CONFIRMAR:-}" != 'si' ]; then
  printf 'Escribí "si" para seguir: '
  read -r respuesta
  [ "$respuesta" = 'si' ] || { echo 'No se cambió nada.'; exit 1; }
fi

echo 'Copia de cómo está la base ahora, por si hace falta volver atrás...'
sh "$SERVIDOR/copia.sh" antes-de-restaurar

echo 'Deteniendo el panel y la API...'
compose stop web api

echo 'Recuperando la copia...'
if ! compose exec -T copias pg_restore --clean --if-exists --single-transaction --exit-on-error \
  --dbname=surpass < "$archivo"; then
  echo 'No se pudo recuperar la copia; la base quedó como estaba. El motivo está arriba.'
  compose up -d --wait
  exit 1
fi

compose up -d --wait
echo 'Listo: SurPass volvió al estado de esa copia.'
