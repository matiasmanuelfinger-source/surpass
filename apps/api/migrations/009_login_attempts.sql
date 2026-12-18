-- Límite de intentos de ingreso.
--
-- Cada intento se anota antes de verificar la contraseña y se borra si el ingreso sale bien: lo
-- que queda son los intentos fallidos. Con cinco en 15 minutos para el mismo correo, el ingreso
-- de ese correo se frena hasta que el más viejo sale de la ventana.
--
-- Es una tabla de plataforma, como users: un intento de ingreso no pertenece a un barrio.
-- No guarda el correo escrito (ahí a veces termina una contraseña): guarda una huella con clave.

create table login_attempts (
  id bigint generated always as identity primary key,
  email_hash text not null,
  at timestamptz not null default now()
);
create index login_attempts_email_idx on login_attempts (email_hash, at);
create index login_attempts_at_idx on login_attempts (at);

-- Sin update: la API puede anotar y limpiar, pero no correr la fecha de un intento.
grant select, insert, delete on login_attempts to surpass_app;
