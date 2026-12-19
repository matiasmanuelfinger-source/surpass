-- Datos de conexión de cada equipo, que carga soporte: dónde está en la red del barrio, con qué
-- usuario y clave se entra y qué aparato es. El agente del barrio los pide con la clave del equipo.
-- La clave del aparato va cifrada por la API (AES-256-GCM, clave derivada de JWT_SECRET).
alter table devices
  add column host text check (host ~ '^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$'),
  add column port integer check (port between 1 and 65535),
  add column username text check (char_length(username) between 1 and 64),
  add column password_sealed bytea,
  add column model text check (char_length(model) between 1 and 80),
  add column serial_number text check (char_length(serial_number) between 1 and 80);
