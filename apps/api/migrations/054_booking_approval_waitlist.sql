-- Reservas con aprobación previa y lista de espera.
--
-- Un espacio puede pedir que la administración apruebe cada reserva (`requires_approval`). La
-- reserva copia esa regla al hacerse (`needs_approval`), así cambiarla después no toca las que ya
-- están. Mientras espera, ocupa el horario. La revisión es una sola y no se cambia; rechazar
-- además cancela la reserva (con las columnas de siempre), que libera el horario.
--
-- Lista de espera: quien quiere un horario ocupado se anota. Cuando una reserva se cancela o se
-- rechaza, la API le da el horario al primero de la lista que entra, y el anotado queda atado a
-- esa reserva. Quien se anotó puede salir de la lista.

alter table amenities add column requires_approval boolean not null default false;
alter table amenity_bookings add column needs_approval boolean not null default false;

create table amenity_booking_reviews (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  booking_id uuid not null unique,
  decision text not null check (decision in ('approved', 'rejected')),
  reason text check (char_length(trim(reason)) between 1 and 300),
  reviewed_by uuid not null references users (id),
  reviewed_by_name text not null,
  reviewed_at timestamptz not null default now(),
  foreign key (booking_id, community_id) references amenity_bookings (id, community_id),
  check (decision = 'approved' or reason is not null)
);

create table amenity_waitlist (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  amenity_id uuid not null,
  lot_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  joined_by uuid not null references users (id),
  joined_by_person_id uuid not null,
  joined_by_name text not null,
  created_at timestamptz not null default now(),
  left_at timestamptz,
  left_by uuid references users (id),
  booking_id uuid unique,
  foreign key (amenity_id, community_id) references amenities (id, community_id),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (joined_by_person_id, community_id) references persons (id, community_id),
  foreign key (booking_id, community_id) references amenity_bookings (id, community_id),
  check ((left_at is null) = (left_by is null)),
  check (left_at is null or booking_id is null)
);
create unique index amenity_waitlist_once on amenity_waitlist (amenity_id, lot_id, starts_at, ends_at)
  where left_at is null and booking_id is null;
create index amenity_waitlist_amenity_idx on amenity_waitlist (amenity_id, created_at)
  where left_at is null and booking_id is null;

do $$
declare
  t text;
begin
  foreach t in array array['amenity_booking_reviews', 'amenity_waitlist'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
    execute format('grant select, insert on %I to surpass_app', t);
  end loop;
end $$;

-- Las revisiones no se tocan; de la lista solo se escribe la salida o la reserva que le tocó.
create trigger amenity_booking_reviews_no_change before update or delete on amenity_booking_reviews
  for each row execute function forbid_change();
create trigger amenity_booking_reviews_no_truncate before truncate on amenity_booking_reviews
  for each statement execute function forbid_change();
grant update (left_at, left_by, booking_id) on amenity_waitlist to surpass_app;
