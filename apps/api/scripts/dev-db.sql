-- Roles y bases para desarrollo y pruebas. Correr una vez como superusuario de PostgreSQL.
--   surpass      dueño del esquema; solo corre migraciones.
--   surpass_app  permisos de la aplicación (sin login); las migraciones le dan acceso a las tablas.
--   surpass_api  usuario con el que se conecta la API; hereda de surpass_app y queda sujeto
--                al aislamiento por barrio.
-- Las contraseñas de este archivo son solo para entornos locales.
create role surpass login password 'surpass' createrole;
create role surpass_app nologin;
create role surpass_api login password 'surpass_api' in role surpass_app;
create database surpass_dev owner surpass;
create database surpass_test owner surpass;
-- Base de las pruebas de punta a punta del panel web: se vacía en cada corrida.
create database surpass_e2e owner surpass;
