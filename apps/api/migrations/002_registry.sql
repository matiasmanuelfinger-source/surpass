-- Padrón de cada barrio: lotes, personas, vínculos con el lote, vehículos y mascotas.
--
-- Las claves foráneas entre tablas de un barrio son compuestas (id, community_id). PostgreSQL
-- verifica las claves foráneas sin aplicar las políticas por fila, así que una clave simple
-- dejaría apuntar una fila de un barrio a una fila de otro.

-- Corrige la relación puesto -> acceso de la migración 001, que era por id solo.
alter table gates add constraint gates_id_community_key unique (id, community_id);
alter table guard_posts drop constraint guard_posts_gate_id_fkey;
alter table guard_posts add constraint guard_posts_gate_fkey
  foreign key (gate_id, community_id) references gates (id, community_id) on delete cascade;

create table lots (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  code text not null check (length(trim(code)) > 0),
  block text,
  status text not null default 'occupied' check (status in ('occupied', 'vacant', 'under_construction')),
  notes text,
  created_at timestamptz not null default now(),
  unique (community_id, code),
  unique (id, community_id)
);

create table persons (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  -- Cuenta con la que esta persona entra a la app, si tiene.
  user_id uuid references users (id) on delete set null,
  full_name text not null check (length(trim(full_name)) > 0),
  document_number text check (document_number ~ '^[0-9A-Z]{5,15}$'),
  birth_date date,
  phone text,
  email text,
  created_at timestamptz not null default now(),
  unique (community_id, document_number),
  unique (community_id, user_id),
  unique (id, community_id)
);
create index persons_name_idx on persons (community_id, lower(full_name));

create table lot_links (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  lot_id uuid not null,
  person_id uuid not null,
  kind text not null check (kind in ('owner', 'cohabitant', 'tenant', 'employee', 'provider')),
  valid_from date,
  valid_until date,
  created_at timestamptz not null default now(),
  foreign key (lot_id, community_id) references lots (id, community_id) on delete cascade,
  foreign key (person_id, community_id) references persons (id, community_id) on delete cascade,
  unique (lot_id, person_id, kind),
  check (valid_from is null or valid_until is null or valid_from <= valid_until)
);
create index lot_links_person_idx on lot_links (person_id);

create table vehicles (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  lot_id uuid,
  person_id uuid,
  -- Patente normalizada: mayúsculas, sin espacios ni guiones.
  plate text not null check (plate ~ '^[A-Z0-9]{5,8}$'),
  brand text,
  model text,
  color text,
  created_at timestamptz not null default now(),
  foreign key (lot_id, community_id) references lots (id, community_id) on delete cascade,
  foreign key (person_id, community_id) references persons (id, community_id) on delete cascade,
  unique (community_id, plate),
  check (lot_id is not null or person_id is not null)
);

create table pets (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  lot_id uuid not null,
  name text not null check (length(trim(name)) > 0),
  species text,
  notes text,
  created_at timestamptz not null default now(),
  foreign key (lot_id, community_id) references lots (id, community_id) on delete cascade
);

do $$
declare
  t text;
begin
  foreach t in array array['lots', 'persons', 'lot_links', 'vehicles', 'pets'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
    execute format('grant select, insert, update, delete on %I to surpass_app', t);
  end loop;
end $$;
