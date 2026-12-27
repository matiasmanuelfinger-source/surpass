#!/bin/sh
# Corre dentro del servicio "copias-afuera" (imagen de rclone). Cada 10 minutos:
#   1. Sube a un almacenamiento aparte (S3: Cloudflare R2, Backblaze B2, AWS, Wasabi…) las copias
#      de servidor/copias que todavía no estén allá, cifradas con COPIAS_AFUERA_CLAVE. Allá se
#      guardan las de los últimos COPIAS_AFUERA_DIAS días.
#   2. Revisa que haya copia de hoy (o de ayer, antes de las 4), que se haya subido y que al disco
#      le quede lugar. Si está todo bien avisa una vez por día a COPIAS_AVISO_URL; si algo falla,
#      avisa a COPIAS_AVISO_URL/fail (a lo sumo una vez por hora). Es la forma de healthchecks.io:
#      si un día no llega el aviso bueno, ellos mandan un correo.
#
# También sirve para traer una copia de vuelta (la usa servidor/traer-copia.sh):
#   copias-afuera.sh listar           las copias que hay afuera
#   copias-afuera.sh traer ARCHIVO    la baja, descifrada, a /destino

set -u

configurado() {
  [ -n "${COPIAS_AFUERA_ENDPOINT:-}" ] && [ -n "${COPIAS_AFUERA_BUCKET:-}" ] &&
    [ -n "${COPIAS_AFUERA_ID:-}" ] && [ -n "${COPIAS_AFUERA_SECRETO:-}" ] && [ -n "${COPIAS_AFUERA_CLAVE:-}" ]
}

preparar_rclone() {
  # Sin archivo de configuración: todo va en variables. Que no lo anuncie en cada vuelta.
  export RCLONE_LOG_LEVEL=ERROR
  # rclone se arma con variables de entorno: "afuera" es el almacenamiento y "cifrado" cifra todo
  # lo que pasa por él. Los nombres de los archivos quedan a la vista (son solo la fecha).
  export RCLONE_CONFIG_AFUERA_TYPE=s3
  export RCLONE_CONFIG_AFUERA_PROVIDER="${COPIAS_AFUERA_PROVEEDOR:-Other}"
  export RCLONE_CONFIG_AFUERA_ENDPOINT="$COPIAS_AFUERA_ENDPOINT"
  export RCLONE_CONFIG_AFUERA_ACCESS_KEY_ID="$COPIAS_AFUERA_ID"
  export RCLONE_CONFIG_AFUERA_SECRET_ACCESS_KEY="$COPIAS_AFUERA_SECRETO"
  export RCLONE_CONFIG_AFUERA_REGION="${COPIAS_AFUERA_REGION:-auto}"
  export RCLONE_CONFIG_AFUERA_NO_CHECK_BUCKET=true
  export RCLONE_CONFIG_CIFRADO_TYPE=crypt
  export RCLONE_CONFIG_CIFRADO_REMOTE="afuera:$COPIAS_AFUERA_BUCKET/surpass"
  export RCLONE_CONFIG_CIFRADO_FILENAME_ENCRYPTION=off
  export RCLONE_CONFIG_CIFRADO_DIRECTORY_NAME_ENCRYPTION=false
  RCLONE_CONFIG_CIFRADO_PASSWORD=$(rclone obscure "$COPIAS_AFUERA_CLAVE")
  export RCLONE_CONFIG_CIFRADO_PASSWORD
}

case "${1:-}" in
  listar)
    configurado || { echo 'Las copias afuera no están configuradas (servidor/LEEME.md).'; exit 1; }
    preparar_rclone
    exec rclone lsf --format tsp --separator '  ' cifrado: --include 'surpass-*.dump'
    ;;
  traer)
    configurado || { echo 'Las copias afuera no están configuradas (servidor/LEEME.md).'; exit 1; }
    case "${2:-}" in
      surpass-*.dump) ;;
      *) echo 'Indicá qué copia traer, por ejemplo surpass-2027-01-15.dump'; exit 1 ;;
    esac
    preparar_rclone
    exec rclone copy "cifrado:$2" /destino
    ;;
esac

avisar() {
  # $1: "" si está todo bien, "/fail" si no. $2: qué pasó (va en el cuerpo del aviso).
  [ -n "${COPIAS_AVISO_URL:-}" ] || return 0
  wget -q -T 20 -O /dev/null --post-data "$2" "${COPIAS_AVISO_URL%/}$1" ||
    echo "$(date '+%Y-%m-%d %H:%M') no se pudo mandar el aviso a COPIAS_AVISO_URL"
}

if configurado; then
  preparar_rclone
  echo "$(date '+%Y-%m-%d %H:%M') copias afuera: $COPIAS_AFUERA_ENDPOINT, carpeta $COPIAS_AFUERA_BUCKET/surpass"
else
  echo "$(date '+%Y-%m-%d %H:%M') copias afuera sin configurar: las copias quedan solo en este servidor"
fi

ultimo_bien=''
ultimo_mal=0
while true; do
  problemas=''
  hoy=$(date +%Y-%m-%d)
  ayer=$(date -d "@$(( $(date +%s) - 86400 ))" +%Y-%m-%d)
  # La copia de hoy se hace a las 3: hasta las 4 alcanza con la de ayer.
  if [ ! -f "/copias/surpass-$hoy.dump" ] && { [ "$(date +%H)" -ge 4 ] || [ ! -f "/copias/surpass-$ayer.dump" ]; }; then
    problemas="${problemas}No está la copia diaria de la base. "
  fi
  if configurado; then
    if rclone copy /copias cifrado: --include 'surpass-*.dump'; then
      rclone delete cifrado: --include 'surpass-*.dump' --min-age "${COPIAS_AFUERA_DIAS:-60}d" ||
        echo "$(date '+%Y-%m-%d %H:%M') no se pudieron borrar las copias viejas de afuera"
    else
      problemas="${problemas}No se pudieron subir las copias al almacenamiento de afuera. "
    fi
  fi
  usado=$(df -P /copias | awk 'NR==2 { gsub("%", "", $5); print $5 }')
  if [ -n "$usado" ] && [ "$usado" -ge "${DISCO_LIMITE:-90}" ]; then
    problemas="${problemas}El disco del servidor está al ${usado} %. "
  fi

  ahora=$(date +%s)
  if [ -n "$problemas" ]; then
    echo "$(date '+%Y-%m-%d %H:%M') PROBLEMA: $problemas"
    if [ $(( ahora - ultimo_mal )) -ge 3600 ]; then
      avisar /fail "SurPass: $problemas"
      ultimo_mal=$ahora
    fi
    ultimo_bien=''
  elif [ "$ultimo_bien" != "$hoy" ]; then
    avisar '' "SurPass: copia del $hoy guardada$(configurado && echo ' y subida afuera'). Disco al ${usado} %."
    ultimo_bien=$hoy
  fi
  sleep 600
done
