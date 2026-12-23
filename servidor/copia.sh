#!/bin/sh
# Hace ya mismo una copia de la base en servidor/copias (además de la diaria automática).
#   sh servidor/copia.sh [motivo]     el motivo va en el nombre del archivo (de fábrica, "a-mano")
set -eu
. "$(dirname "$0")/comun.sh"

comprobar_docker
comprobar_instalado

mkdir -p "$SERVIDOR/copias"
motivo=$(printf '%s' "${1:-a-mano}" | tr -c 'a-z0-9-' '-')
nombre="surpass-$(TZ=America/Argentina/Buenos_Aires date +%Y-%m-%d-%H%M%S)-$motivo.dump"
if [ -e "$SERVIDOR/copias/$nombre" ]; then sleep 1; nombre="surpass-$(TZ=America/Argentina/Buenos_Aires date +%Y-%m-%d-%H%M%S)-$motivo.dump"; fi
if compose exec -T copias pg_dump --format=custom --file="/copias/$nombre.parcial" &&
  compose exec -T copias mv "/copias/$nombre.parcial" "/copias/$nombre"; then
  echo "Copia guardada: servidor/copias/$nombre"
else
  compose exec -T copias rm -f "/copias/$nombre.parcial" || true
  echo 'No se pudo hacer la copia. El motivo está arriba.'
  exit 1
fi
