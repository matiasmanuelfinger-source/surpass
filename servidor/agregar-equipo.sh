#!/bin/sh
# Suma un equipo del acceso (cámara, facial, lector o relé Shelly) al agente del barrio.
# Pide la clave que muestra SurPass al dar de alta el equipo en Equipos (se ve una sola vez) y la
# guarda en servidor/agente/claves.txt. El agente la toma solo en unos segundos.
set -eu
. "$(dirname "$0")/comun.sh"

comprobar_docker
comprobar_instalado
mkdir -p "$SERVIDOR/agente"
archivo="$SERVIDOR/agente/claves.txt"
[ -f "$archivo" ] || echo '# Claves de los equipos del acceso, una por renglón. No compartir.' > "$archivo"

printf 'Pegá la clave del equipo (empieza con sp.): '
read -r clave
clave=$(printf '%s' "$clave" | tr -d ' \r')
if ! printf '%s' "$clave" | grep -Eq '^sp\.[0-9a-f-]{36}\.[0-9a-f-]{36}\.[A-Za-z0-9_-]+$'; then
  echo 'Eso no parece una clave de equipo de SurPass. Copiala de nuevo desde Equipos.'
  exit 1
fi
equipo=$(printf '%s' "$clave" | cut -d. -f3)
# Si el equipo ya estaba (por ejemplo, se le generó una clave nueva), se cambia la vieja.
grep -Ev "^sp\.[0-9a-f-]{36}\.$equipo\." "$archivo" > "$archivo.nuevo" || true
echo "$clave" >> "$archivo.nuevo"
mv "$archivo.nuevo" "$archivo"
chmod 644 "$archivo"
echo 'Listo: el agente toma el equipo en unos segundos.'
sleep 15
echo ''
compose exec -T agente cat /datos/direcciones-para-los-equipos.txt || true
