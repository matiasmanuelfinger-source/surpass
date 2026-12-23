-- «Olvidé mi contraseña» desde el ingreso: la persona lo pide y la administración de cada barrio
-- donde tiene un rol lo ve en Usuarios, para mandarle el enlace. No guarda nada secreto: el enlace
-- lo sigue generando la administración. Si el pedido sigue abierto sale de si después se generó un
-- enlace. De solo agregado.
create table password_help_requests (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  user_id uuid not null references users (id),
  created_at timestamptz not null default now()
);
create index password_help_requests_user_idx on password_help_requests (community_id, user_id, created_at desc);

alter table password_help_requests enable row level security;
alter table password_help_requests force row level security;
create policy community_isolation on password_help_requests
  using (community_id = app_current_community()) with check (community_id = app_current_community());
grant select, insert on password_help_requests to surpass_app;
create trigger password_help_requests_no_change before update or delete on password_help_requests
  for each row execute function forbid_change();
create trigger password_help_requests_no_truncate before truncate on password_help_requests
  for each statement execute function forbid_change();
