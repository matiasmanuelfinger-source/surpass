-- Equipos del acceso: cámaras de patentes, terminales faciales y lectores de TAG de las marcas
-- que trabajamos. Cada equipo pertenece a un puesto y mira un sentido (entrada o salida). El
-- agente del barrio se identifica con la clave del equipo; en la base queda solo su huella.
create table devices (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  guard_post_id uuid not null,
  name text not null check (char_length(name) between 1 and 80),
  brand text not null check (brand in ('zkteco', 'dahua', 'hikvision')),
  kind text not null check (kind in ('plate_camera', 'face_terminal', 'tag_reader')),
  direction text not null check (direction in ('entry', 'exit')),
  key_hash text not null,
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  retired_by uuid references users (id),
  foreign key (guard_post_id, community_id) references guard_posts (id, community_id),
  unique (id, community_id),
  check ((retired_at is null) = (retired_by is null))
);
create index devices_post_idx on devices (guard_post_id);

alter table vehicles add constraint vehicles_id_community_key unique (id, community_id);

-- TAG (etiqueta del parabrisas) asignado a un vehículo del padrón. Se quita, no se borra.
create table vehicle_tags (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  vehicle_id uuid not null,
  tag_number text not null check (tag_number ~ '^[0-9A-F]{4,32}$'),
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references users (id),
  foreign key (vehicle_id, community_id) references vehicles (id, community_id) on delete cascade,
  unique (id, community_id),
  check ((removed_at is null) = (removed_by is null))
);
create unique index vehicle_tags_active on vehicle_tags (community_id, tag_number) where removed_at is null;

-- Lo que leyó cada equipo y lo que decidió SurPass. De solo agregado.
create table device_reads (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  device_id uuid not null,
  read_at timestamptz not null default now(),
  value text not null check (char_length(value) between 1 and 64),
  decision text not null check (decision in ('opened', 'guard', 'refused', 'no_shift', 'repeat')),
  reason text not null,
  person_id uuid,
  full_name text,
  lot_id uuid,
  movement_id uuid,
  simulated boolean not null default false,
  foreign key (device_id, community_id) references devices (id, community_id),
  foreign key (movement_id, community_id) references movements (id, community_id),
  unique (id, community_id)
);
create index device_reads_device_idx on device_reads (device_id, read_at desc);

-- Órdenes de apertura para el agente: las automáticas (con la lectura) y las del guardia.
create table device_commands (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  device_id uuid not null,
  action text not null default 'open' check (action in ('open')),
  reason text not null,
  read_id uuid,
  requested_by uuid references users (id),
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  foreign key (device_id, community_id) references devices (id, community_id),
  foreign key (read_id, community_id) references device_reads (id, community_id)
);
create index device_commands_pending_idx on device_commands (device_id, created_at) where delivered_at is null;

alter table movements drop constraint movements_method_check;
alter table movements add constraint movements_method_check
  check (method in ('manual', 'dni_scan', 'regularization', 'qr', 'plate', 'face', 'tag'));

do $$
declare
  t text;
begin
  foreach t in array array['devices', 'vehicle_tags', 'device_reads', 'device_commands'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
  end loop;
end $$;

grant select, insert, update on devices, vehicle_tags, device_commands to surpass_app;
grant select, insert on device_reads to surpass_app;
create trigger device_reads_no_change before update or delete on device_reads
  for each row execute function forbid_change();
create trigger device_reads_no_truncate before truncate on device_reads
  for each statement execute function forbid_change();
