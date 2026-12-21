# Partes compartidas por los scripts del servidor. Se incluye con ". servidor/comun.sh".

SERVIDOR=$(cd "$(dirname "$0")" && pwd)
ENV_FILE="$SERVIDOR/.env"
COMPOSE_FILE="$SERVIDOR/docker-compose.yml"

comprobar_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    echo 'No encuentro Docker. Instalalo con: curl -fsSL https://get.docker.com | sh'
    exit 1
  fi
  if ! docker compose version >/dev/null 2>&1; then
    echo 'Falta Docker Compose (docker compose). Instalá Docker desde https://get.docker.com, que lo trae.'
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    echo 'Docker no responde. Revisá que esté andando (systemctl start docker) y que tu usuario pueda usarlo (o corré el script con sudo).'
    exit 1
  fi
}

comprobar_instalado() {
  if [ ! -f "$ENV_FILE" ]; then
    echo 'SurPass todavía no está instalado en este servidor. Corré primero servidor/instalar.sh.'
    exit 1
  fi
}

compose() {
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"
}
