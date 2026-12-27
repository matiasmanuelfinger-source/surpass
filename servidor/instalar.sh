#!/bin/sh
# Instala SurPass en este servidor y lo arranca con HTTPS.
# La primera vez pregunta el dominio y un correo, y genera las claves internas en servidor/.env.
# Después se puede correr de nuevo sin problema: no toca los datos ni las claves.
set -eu
. "$(dirname "$0")/comun.sh"

comprobar_docker

nuevo_secreto() {
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
}

if [ ! -f "$ENV_FILE" ]; then
  echo 'Primera vez: hacen falta dos datos.'
  printf 'Dominio de SurPass (por ejemplo surpass.com.ar o app.surpass.com.ar): '
  read -r dominio
  printf 'Correo para avisos del certificado HTTPS (Let'"'"'s Encrypt): '
  read -r correo
  dominio=$(printf '%s' "$dominio" | tr 'A-Z' 'a-z' | sed 's#^https\{0,1\}://##; s#/.*$##')
  case "$dominio" in
    ''|*' '*|*[!a-z0-9.-]*|.*|*.|*..*) echo "\"$dominio\" no parece un dominio. Probá de nuevo."; exit 1 ;;
    *.*) ;;
    *) echo "\"$dominio\" no parece un dominio. Probá de nuevo."; exit 1 ;;
  esac
  case "$correo" in
    *@*.*) ;;
    *) echo "\"$correo\" no parece un correo. Probá de nuevo."; exit 1 ;;
  esac
  umask 077
  cat > "$ENV_FILE" <<FIN
# Claves internas de esta instalación de SurPass. No compartir ni borrar:
# sin este archivo no se puede volver a abrir la base de datos ni validar los QR entregados.
SURPASS_DOMAIN=$dominio
ACME_EMAIL=$correo
POSTGRES_PASSWORD=$(nuevo_secreto)
SURPASS_OWNER_PASSWORD=$(nuevo_secreto)
SURPASS_API_PASSWORD=$(nuevo_secreto)
JWT_SECRET=$(nuevo_secreto)
# Días que se guardan las copias diarias de la base.
COPIAS_DIAS=14
FIN
  echo "Claves generadas en $ENV_FILE. Guardá una copia de ese archivo fuera del servidor."
fi
# La clave que cifra las copias que salen del servidor (las instalaciones de antes no la tienen).
if ! grep -q '^COPIAS_AFUERA_CLAVE=' "$ENV_FILE"; then
  umask 077
  {
    echo '# Clave que cifra las copias guardadas fuera del servidor. Sin ella no se pueden abrir.'
    echo "COPIAS_AFUERA_CLAVE=$(nuevo_secreto)"
  } >> "$ENV_FILE"
  echo "Se agregó a $ENV_FILE la clave de las copias de afuera. Guardá de nuevo una copia de ese archivo fuera del servidor."
fi
mkdir -p "$SERVIDOR/copias"
# El agente del barrio lee las claves de los equipos de servidor/agente/claves.txt.
mkdir -p "$SERVIDOR/agente"
if [ ! -f "$SERVIDOR/agente/claves.txt" ]; then
  (umask 077; echo '# Claves de los equipos del acceso, una por renglón. Se cargan con servidor/agregar-equipo.sh.' > "$SERVIDOR/agente/claves.txt")
  chmod 644 "$SERVIDOR/agente/claves.txt"
fi

dominio=$(sed -n 's/^SURPASS_DOMAIN=//p' "$ENV_FILE")
echo 'Preparando y arrancando SurPass (la primera vez puede tardar 10 minutos o más)...'
if ! compose up -d --build --wait; then
  echo ''
  echo 'SurPass no pudo arrancar. Copiá el texto de arriba y mandalo a soporte.'
  exit 1
fi
echo ''
echo "SurPass está andando en https://$dominio"
echo 'Si el navegador avisa que la conexión no es segura, esperá un minuto: Caddy está pidiendo el'
echo 'certificado. Si sigue, revisá que el dominio apunte a este servidor y que los puertos 80 y 443'
echo 'estén abiertos (servidor/LEEME.md).'
echo 'Si es la primera vez, creá tu usuario con servidor/crear-administrador.sh.'
