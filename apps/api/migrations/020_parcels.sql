-- Paquetería: la guardia de turno recibe un paquete para una UF y registra cómo sale de la
-- guardia: lo retira alguien, se devuelve al correo o se anula porque se cargó por error.
--
-- Nada se edita ni se borra. El estado del paquete sale de si tiene salida y de qué tipo.

create table parcels (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  lot_id uuid not null,
  -- Para quién, tal como figura en la etiqueta: puede no estar en el padrón.
  recipient_name text not null check (char_length(trim(recipient_name)) between 1 and 120),
  carrier text check (char_length(carrier) <= 80),
  description text check (char_length(description) <= 200),
  pieces smallint not null default 1 check (pieces between 1 and 20),
  shift_id uuid not null,
  received_by uuid not null references users (id),
  received_by_name text not null,
  received_at timestamptz not null default now(),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (shift_id, community_id) references shifts (id, community_id),
  unique (id, community_id)
);
create index parcels_lot_idx on parcels (community_id, lot_id, received_at desc);
create index parcels_received_idx on parcels (community_id, received_at desc);

create table parcel_handoffs (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  parcel_id uuid not null,
  outcome text not null check (outcome in ('picked_up', 'returned', 'mistake')),
  picked_up_by text check (char_length(picked_up_by) <= 120),
  note text check (char_length(note) <= 300),
  shift_id uuid not null,
  handed_by uuid not null references users (id),
  handed_by_name text not null,
  handed_at timestamptz not null default now(),
  foreign key (parcel_id, community_id) references parcels (id, community_id),
  foreign key (shift_id, community_id) references shifts (id, community_id),
  -- Un paquete sale una sola vez de la guardia.
  unique (parcel_id),
  check ((outcome = 'picked_up') = (picked_up_by is not null)),
  check (outcome = 'picked_up' or note is not null)
);

do $$
declare
  t text;
begin
  foreach t in array array['parcels', 'parcel_handoffs'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
    execute format('grant select, insert on %I to surpass_app', t);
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
