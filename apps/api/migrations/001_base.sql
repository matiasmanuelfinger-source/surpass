-- Base de la plataforma: organizaciones, barrios, usuarios, roles, accesos, puestos y auditoría.
--
-- Aislamiento por barrio: toda tabla con datos de un barrio lleva community_id y una política
-- de seguridad por fila. La API fija el barrio de la operación con set_config('app.community_id')
-- dentro de una transacción; sin ese valor la tabla se ve vacía. FORCE hace que la política
-- valga también para el dueño del esquema.

do $$
begin
  if not exists (select from pg_roles where rolname = 'surpass_app') then
    create role surpass_app nologin;
  end if;
end $$;

create function app_current_community() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.community_id', true), '')::uuid $$;

create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  created_at timestamptz not null default now()
);

create table communities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references organizations (id),
  name text not null check (length(trim(name)) > 0),
  kind text not null default 'barrio' check (kind in ('barrio', 'country', 'club')),
  settings jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index communities_organization_idx on communities (organization_id);

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  full_name text not null check (length(trim(full_name)) > 0),
  password_hash text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index users_email_idx on users (lower(email));

create table role_assignments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  role text not null check (role in (
    'super_admin', 'platform_support', 'org_admin',
    'community_admin', 'community_staff', 'maintenance',
    'security_chief', 'shift_supervisor', 'guard', 'patrol_guard',
    'owner', 'cohabitant', 'tenant'
  )),
  scope text not null check (scope in ('platform', 'organization', 'community')),
  organization_id uuid references organizations (id) on delete cascade,
  community_id uuid references communities (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint role_assignments_scope_target check (
    (scope = 'platform' and organization_id is null and community_id is null)
    or (scope = 'organization' and organization_id is not null and community_id is null)
    or (scope = 'community' and community_id is not null and organization_id is null)
  ),
  constraint role_assignments_unique unique nulls not distinct (user_id, role, organization_id, community_id)
);
create index role_assignments_community_idx on role_assignments (community_id);

-- Accesos (porterías) y puestos de guardia de cada barrio.
create table gates (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  created_at timestamptz not null default now(),
  unique (community_id, name)
);

create table guard_posts (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  gate_id uuid not null references gates (id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  created_at timestamptz not null default now(),
  unique (gate_id, name)
);

alter table gates enable row level security;
alter table gates force row level security;
create policy community_isolation on gates
  using (community_id = app_current_community())
  with check (community_id = app_current_community());

alter table guard_posts enable row level security;
alter table guard_posts force row level security;
create policy community_isolation on guard_posts
  using (community_id = app_current_community())
  with check (community_id = app_current_community());

-- Auditoría: solo se agrega. Las entradas de un barrio se escriben y se leen con ese barrio
-- en contexto; las de plataforma (community_id nulo), sin barrio en contexto.
create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_user_id uuid references users (id),
  community_id uuid references communities (id),
  action text not null,
  entity text not null,
  entity_id text,
  detail jsonb not null default '{}'
);
create index audit_log_community_idx on audit_log (community_id, at desc);

alter table audit_log enable row level security;
alter table audit_log force row level security;
create policy community_isolation on audit_log
  using (community_id is not distinct from app_current_community())
  with check (community_id is not distinct from app_current_community());

create function audit_log_is_append_only() returns trigger
  language plpgsql
  as $$
begin
  raise exception 'audit_log es de solo agregado: no admite cambios ni borrado';
end $$;

create trigger audit_log_no_change
  before update or delete on audit_log
  for each row execute function audit_log_is_append_only();

create trigger audit_log_no_truncate
  before truncate on audit_log
  for each statement execute function audit_log_is_append_only();

grant usage on schema public to surpass_app;
grant select, insert, update, delete
  on organizations, communities, users, role_assignments, gates, guard_posts
  to surpass_app;
grant select, insert on audit_log to surpass_app;
