#!/bin/sh
# Corre una sola vez, cuando la base se crea. Arma los mismos roles que apps/api/scripts/dev-db.sql,
# con las contraseñas generadas para esta instalación. No usa "set": según los permisos del archivo,
# la imagen de PostgreSQL lo ejecuta o lo incorpora a su propio script de arranque.
#   surpass      dueño del esquema; solo corre migraciones.
#   surpass_app  permisos de la aplicación (sin login).
#   surpass_api  usuario con el que se conecta la API, sujeto al aislamiento por barrio.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" \
  -v owner_password="$SURPASS_OWNER_PASSWORD" -v api_password="$SURPASS_API_PASSWORD" <<'EOSQL'
create role surpass login password :'owner_password' createrole;
create role surpass_app nologin;
create role surpass_api login password :'api_password' in role surpass_app;
create database surpass owner surpass;
EOSQL
