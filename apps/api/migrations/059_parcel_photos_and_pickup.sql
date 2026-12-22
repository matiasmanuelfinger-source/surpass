-- Paquetería: fotos del paquete al recibirlo y a quién autoriza el vecino a retirarlo.
-- Las dos son de solo agregado: una autorización nueva reemplaza a la anterior (vale la última).

create table parcel_photos (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  parcel_id uuid not null,
  position smallint not null check (position between 1 and 3),
  content bytea not null check (octet_length(content) between 1 and 400000),
  created_at timestamptz not null default now(),
  foreign key (parcel_id, community_id) references parcels (id, community_id),
  unique (parcel_id, position)
);

create table parcel_pickup_authorizations (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  parcel_id uuid not null,
  -- Quién lo va a retirar, tal como lo escribió el vecino: puede no estar en el padrón.
  name text not null check (char_length(trim(name)) between 1 and 120),
  document text check (char_length(document) <= 20),
  authorized_by uuid not null references users (id),
  authorized_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (parcel_id, community_id) references parcels (id, community_id)
);
create index parcel_pickup_authorizations_parcel_idx on parcel_pickup_authorizations (parcel_id, created_at desc);

do $$
declare
  t text;
begin
  foreach t in array array['parcel_photos', 'parcel_pickup_authorizations'] loop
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
