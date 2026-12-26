#!/bin/sh
# Trae a servidor/copias una copia guardada afuera (descifrada), para recuperarla después con
# servidor/restaurar.sh. Sirve también en un servidor nuevo, con el mismo servidor/.env.
#   sh servidor/traer-copia.sh                         lista las copias que hay afuera
#   sh servidor/traer-copia.sh surpass-2027-01-15.dump trae esa
set -eu
. "$(dirname "$0")/comun.sh"

comprobar_docker
comprobar_instalado
mkdir -p "$SERVIDOR/copias"

if [ -z "${1:-}" ]; then
  echo 'Copias guardadas afuera (fecha, tamaño en bytes, archivo):'
  compose run --rm --no-deps copias-afuera listar
  echo 'Para traer una: sh servidor/traer-copia.sh surpass-AAAA-MM-DD.dump'
  exit 0
fi

if compose run --rm --no-deps -v "$SERVIDOR/copias:/destino" copias-afuera traer "$1"; then
  if [ -f "$SERVIDOR/copias/$1" ]; then
    echo "Listo: servidor/copias/$1"
    echo "Para recuperarla: sh servidor/restaurar.sh servidor/copias/$1"
    exit 0
  fi
  echo "No encontré $1 afuera. Corré sh servidor/traer-copia.sh para ver cuáles hay."
  exit 1
fi
echo 'No se pudo traer la copia. El motivo está arriba.'
exit 1
