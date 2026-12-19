-- Sectores del barrio: gimnasio, sauna, playroom, SUM. Cada uno con sus equipos, los días y el
-- horario en que abre y quiénes entran (por vínculo con la UF). La administración y el jefe de
-- seguridad pueden dejar a una persona o a una UF sin entrar a un sector, con motivo.
create table sectors (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  name text not null check (char_length(trim(name)) between 1 and 80),
  audience text[] not null default array['owner', 'cohabitant', 'tenant']
    check (cardinality(audience) > 0 and audience <@ array['owner', 'cohabitant', 'tenant', 'employee', 'provider']),
  days smallint[] not null default array[0, 1, 2, 3, 4, 5, 6]::smallint[]
    check (cardinality(days) > 0 and days <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  -- Sin horario abre todo el día. Si cierra antes de abrir, el horario pasa la medianoche.
  opens_at time,
  closes_at time,
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  retired_by uuid references users (id),
  unique (id, community_id),
  check ((opens_at is null) = (closes_at is null)),
  check (opens_at is null or opens_at <> closes_at),
  check ((retired_at is null) = (retired_by is null))
);
create unique index sectors_active_name on sectors (community_id, lower(trim(name))) where retired_at is null;

-- Un equipo está en un puesto del acceso o en un sector, uno de los dos.
alter table devices alter column guard_post_id drop not null;
alter table devices add column sector_id uuid;
alter table devices add constraint devices_sector_fk foreign key (sector_id, community_id) references sectors (id, community_id);
alter table devices add constraint devices_post_or_sector check ((guard_post_id is null) <> (sector_id is null));
create index devices_sector_idx on devices (sector_id);

-- Quién no entra a un sector: una persona del padrón o toda una UF. No se edita: se levanta.
create table sector_blocks (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  sector_id uuid not null,
  person_id uuid,
  lot_id uuid,
  reason text not null check (char_length(trim(reason)) between 1 and 300),
  valid_until date,
  created_by uuid not null references users (id),
  created_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (sector_id, community_id) references sectors (id, community_id),
  foreign key (person_id, community_id) references persons (id, community_id),
  foreign key (lot_id, community_id) references lots (id, community_id),
  unique (id, community_id),
  check ((person_id is null) <> (lot_id is null))
);
create index sector_blocks_sector_idx on sector_blocks (sector_id, created_at desc);

create table sector_block_lifts (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  block_id uuid not null unique,
  reason text not null check (char_length(trim(reason)) between 1 and 300),
  lifted_by uuid not null references users (id),
  lifted_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (block_id, community_id) references sector_blocks (id, community_id)
);

do $$
declare
  t text;
begin
  foreach t in array array['sectors', 'sector_blocks', 'sector_block_lifts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
  end loop;
  foreach t in array array['sector_blocks', 'sector_block_lifts'] loop
    execute format('create trigger %I before update or delete on %I for each row execute function forbid_change()', t || '_no_change', t);
    execute format('create trigger %I before truncate on %I for each statement execute function forbid_change()', t || '_no_truncate', t);
  end loop;
end $$;

grant select, insert, update on sectors to surpass_app;
grant select, insert on sector_blocks, sector_block_lifts to surpass_app;
