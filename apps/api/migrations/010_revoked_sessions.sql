-- Cierre de sesión en el servidor.
--
-- Cada token lleva un identificador de sesión. Al salir, ese identificador se anota acá y el
-- token deja de servir aunque alguien lo haya copiado. Se guarda hasta que el token habría
-- vencido solo; después la fila ya no hace falta.
--
-- Es una tabla de plataforma, como users. No guarda el token, solo su identificador.

create table revoked_sessions (
  token_id uuid primary key,
  expires_at timestamptz not null,
  revoked_at timestamptz not null default now()
);
create index revoked_sessions_expires_idx on revoked_sessions (expires_at);

-- La API anota cierres y limpia los vencidos. No puede cambiar una fila, y la política por fila
-- le impide borrar un cierre que sigue vigente: reabrir una sesión cerrada no es posible.
alter table revoked_sessions enable row level security;
alter table revoked_sessions force row level security;
create policy revoked_sessions_read on revoked_sessions for select using (true);
create policy revoked_sessions_add on revoked_sessions for insert with check (true);
create policy revoked_sessions_clean on revoked_sessions for delete using (expires_at < now());

grant select, insert, delete on revoked_sessions to surpass_app;
