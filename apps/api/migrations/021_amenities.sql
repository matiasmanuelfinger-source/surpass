-- Reservas de espacios comunes: la administración da de alta el SUM, las canchas o la parrilla
-- con su horario y sus límites, y un residente vigente reserva un horario libre para su UF.
--
-- Un espacio no se borra: se da de baja (`retired_at`). Una reserva no se mueve ni se borra: se
-- cancela una vez, con quién y por qué. Que dos reservas vigentes de un espacio no se pisen lo
-- asegura la base (restricción de exclusión); la API además las ordena con un candado por espacio
-- para contestar con un mensaje claro y respetar el tope por UF.

-- Para la restricción de exclusión con el espacio (igualdad) y el rango horario (superposición).
create extension if not exists btree_gist;

create table amenities (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  name text not null check (char_length(trim(name)) between 1 and 80),
  description text check (char_length(description) <= 300),
  -- Horario en hora de Argentina, dentro del mismo día.
  opens_at time not null,
  closes_at time not null check (closes_at > opens_at),
  max_hours smallint not null default 4 check (max_hours between 1 and 24),
  advance_days smallint not null default 30 check (advance_days between 1 and 90),
  max_upcoming_per_lot smallint not null default 2 check (max_upcoming_per_lot between 1 and 10),
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  retired_by uuid references users (id),
  unique (id, community_id)
);
create unique index amenities_active_name on amenities (community_id, lower(trim(name))) where retired_at is null;

create table amenity_bookings (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  amenity_id uuid not null,
  lot_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  note text check (char_length(note) <= 200),
  booked_by uuid not null references users (id),
  booked_by_person_id uuid not null,
  booked_by_name text not null,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid references users (id),
  cancelled_by_name text,
  cancel_reason text check (char_length(cancel_reason) <= 300),
  foreign key (amenity_id, community_id) references amenities (id, community_id),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (booked_by_person_id, community_id) references persons (id, community_id),
  unique (id, community_id),
  check ((cancelled_at is null) = (cancelled_by is null) and (cancelled_at is null) = (cancelled_by_name is null)),
  constraint amenity_bookings_no_overlap exclude using gist (
    amenity_id with =,
    tstzrange(starts_at, ends_at) with &&
  ) where (cancelled_at is null)
);
create index amenity_bookings_amenity_idx on amenity_bookings (amenity_id, starts_at) where cancelled_at is null;
create index amenity_bookings_lot_idx on amenity_bookings (community_id, lot_id, starts_at desc);

do $$
declare
  t text;
begin
  foreach t in array array['amenities', 'amenity_bookings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
  end loop;
end $$;

grant select, insert, update on amenities to surpass_app;
-- De una reserva, la API solo puede anotar la cancelación.
grant select, insert on amenity_bookings to surpass_app;
grant update (cancelled_at, cancelled_by, cancelled_by_name, cancel_reason) on amenity_bookings to surpass_app;
