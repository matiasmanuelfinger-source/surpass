-- Rondas: puntos de control con su código impreso, recorridos con esos puntos en orden, y las
-- rondas que hace la guardia marcando cada punto al pasar.
--
-- Puntos y recorridos son configuración: se cambian y se dan de baja (`retired_at`). Las rondas,
-- sus marcas y su final son de solo agregado. El código de un punto no se guarda: sale del
-- secreto del servidor, del punto y de `code_version` (ver `CheckpointCodes`).

create table checkpoints (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  name text not null check (char_length(trim(name)) between 1 and 80),
  -- Dónde está, para quien lo busca por primera vez.
  hint text check (char_length(hint) <= 200),
  code_version integer not null default 1 check (code_version >= 1),
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  unique (id, community_id)
);
create unique index checkpoints_active_name on checkpoints (community_id, lower(trim(name))) where retired_at is null;

create table patrol_routes (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  name text not null check (char_length(trim(name)) between 1 and 80),
  -- Los puntos en el orden en que se recorren. La API verifica que sean del barrio y estén en servicio.
  checkpoint_ids uuid[] not null check (cardinality(checkpoint_ids) between 1 and 50),
  max_minutes integer not null check (max_minutes between 5 and 480),
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  unique (id, community_id)
);

create table patrols (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  route_id uuid not null,
  -- Lo que pedía el recorrido al empezar: cambiarlo después no cambia una ronda ya hecha.
  route_name text not null,
  checkpoint_ids uuid[] not null check (cardinality(checkpoint_ids) >= 1),
  max_minutes integer not null check (max_minutes between 5 and 480),
  -- El turno de quien la hace, si tenía uno abierto. El rondín puede no tener puesto.
  shift_id uuid,
  guard_user uuid not null references users (id),
  guard_name text not null,
  started_at timestamptz not null default now(),
  foreign key (route_id, community_id) references patrol_routes (id, community_id),
  foreign key (shift_id, community_id) references shifts (id, community_id),
  unique (id, community_id)
);
create index patrols_started_idx on patrols (community_id, started_at desc);
create index patrols_guard_idx on patrols (community_id, guard_user, started_at desc);

create table patrol_scans (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  patrol_id uuid not null,
  checkpoint_id uuid not null,
  scanned_at timestamptz not null default clock_timestamp(),
  foreign key (patrol_id, community_id) references patrols (id, community_id),
  foreign key (checkpoint_id, community_id) references checkpoints (id, community_id),
  -- Cada punto se marca una sola vez por ronda.
  unique (patrol_id, checkpoint_id)
);

create table patrol_ends (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  patrol_id uuid not null,
  -- Por qué terminó sin pasar por todos los puntos; nulo si los marcó todos.
  note text check (char_length(trim(note)) between 1 and 300),
  ended_at timestamptz not null default clock_timestamp(),
  foreign key (patrol_id, community_id) references patrols (id, community_id),
  -- Una ronda termina una sola vez.
  unique (patrol_id)
);

do $$
declare
  t text;
begin
  foreach t in array array['checkpoints', 'patrol_routes', 'patrols', 'patrol_scans', 'patrol_ends'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
  end loop;
  foreach t in array array['patrols', 'patrol_scans', 'patrol_ends'] loop
    execute format(
      'create trigger %I before update or delete on %I for each row execute function forbid_change()',
      t || '_no_change', t
    );
    execute format(
      'create trigger %I before truncate on %I for each statement execute function forbid_change()',
      t || '_no_truncate', t
    );
  end loop;
end $$;

grant select, insert on checkpoints, patrol_routes, patrols, patrol_scans, patrol_ends to surpass_app;
grant update (name, hint, code_version, retired_at) on checkpoints to surpass_app;
grant update (name, checkpoint_ids, max_minutes, retired_at) on patrol_routes to surpass_app;
