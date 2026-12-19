-- Doble factor: un código de seis números de una app (Google Authenticator y similares) además de
-- la contraseña. Obligatorio para el super admin y los administradores de organización y de barrio
-- (decisión de matt); cualquiera lo puede activar desde Mi cuenta.
--
-- La clave de la app se guarda cifrada con una clave derivada de JWT_SECRET y atada a la persona:
-- la base sola no alcanza para generar códigos. Mientras `totp_enabled_at` está vacío la clave es
-- una propuesta que todavía no se confirmó con un código. `totp_last_step` es el último momento
-- (de 30 segundos) con el que se ingresó: un código ya usado no sirve de nuevo.
--
-- Son datos de plataforma, como el resto de users: sin barrio.

alter table users
  add column totp_secret bytea,
  add column totp_enabled_at timestamptz,
  add column totp_last_step bigint,
  add constraint users_totp_enabled_has_secret check (totp_enabled_at is null or totp_secret is not null);

-- Códigos de recuperación: diez por persona, de un solo uso, para entrar si se pierde el teléfono.
-- Se guarda solo su huella.
create table recovery_codes (
  user_id uuid not null references users (id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (user_id, code_hash)
);

grant select, insert, delete on recovery_codes to surpass_app;
grant update (used_at) on recovery_codes to surpass_app;
