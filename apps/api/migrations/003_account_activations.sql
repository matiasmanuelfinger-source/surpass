-- Enlaces de activación: quien da de alta a un usuario genera un enlace de un solo uso con el que
-- esa persona fija su contraseña. Se guarda solo la huella (SHA-256) del enlace, nunca el enlace.
--
-- Es una tabla de plataforma, como users: la cuenta de una persona no pertenece a un barrio.

create table account_activations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  token_hash text not null unique,
  created_by uuid references users (id) on delete set null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index account_activations_user_idx on account_activations (user_id);

grant select, insert, update, delete on account_activations to surpass_app;
