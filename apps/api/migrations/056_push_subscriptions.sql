-- Avisos con el teléfono bloqueado (Web Push).
--
-- Cada teléfono (o navegador) donde alguien activó los avisos deja acá la dirección de su servicio
-- de avisos y sus claves públicas. Es una tabla de plataforma, como users: el aviso es de la
-- persona, no de un barrio. Queda atada a la sesión con que se activó: al salir de esa sesión, o
-- al cerrar todas, deja de recibir avisos sin que haga falta borrarla.

create table push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id),
  endpoint text not null unique,
  p256dh bytea not null check (length(p256dh) = 65),
  auth bytea not null check (length(auth) = 16),
  session_id uuid not null,
  session_version integer not null,
  created_at timestamptz not null default now()
);
create index push_subscriptions_user_idx on push_subscriptions (user_id);

-- La API anota, lee y borra (al apagar los avisos, o cuando el servicio dice que el teléfono ya no está).
grant select, insert, delete on push_subscriptions to surpass_app;
