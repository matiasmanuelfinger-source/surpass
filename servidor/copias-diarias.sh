#!/bin/sh
# Corre dentro del servicio "copias": una copia de la base por día, desde las 3 de la mañana
# (hora de Argentina), en servidor/copias. Si el día todavía no tiene copia, la hace apenas
# arranca. Guarda las de los últimos COPIAS_DIAS días y borra las más viejas.
#
# Cada copia es un archivo de pg_dump (formato propio de PostgreSQL). Se recupera con
# servidor/restaurar.sh.

mkdir -p /copias
while true; do
  hoy=$(date +%Y-%m-%d)
  hora=$(date +%H)
  archivo="/copias/surpass-$hoy.dump"
  if [ ! -f "$archivo" ] && { [ "$hora" -ge 3 ] || [ -z "$(ls /copias/surpass-*.dump 2>/dev/null)" ]; }; then
    # Se escribe con otro nombre y se renombra al final: una copia cortada a la mitad nunca
    # queda con el nombre de una buena.
    if pg_dump --format=custom --file="$archivo.parcial" && mv "$archivo.parcial" "$archivo"; then
      echo "$(date '+%Y-%m-%d %H:%M') copia guardada: $(basename "$archivo")"
    else
      rm -f "$archivo.parcial"
      echo "$(date '+%Y-%m-%d %H:%M') NO se pudo hacer la copia; se reintenta en 10 minutos"
      sleep 600
      continue
    fi
    find /copias -name 'surpass-*.dump' -mtime +"${COPIAS_DIAS:-14}" -print -delete
  fi
  sleep 600
done
