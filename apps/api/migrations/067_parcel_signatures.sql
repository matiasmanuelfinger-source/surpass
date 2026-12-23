-- Firma de quien retira un paquete: una por paquete, JPEG de hasta 100 KB, de solo agregado.
create table parcel_handoff_signatures (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  parcel_id uuid not null unique,
  content bytea not null check (octet_length(content) between 1 and 100000),
  created_at timestamptz not null default now(),
  foreign key (parcel_id, community_id) references parcels (id, community_id)
);

alter table parcel_handoff_signatures enable row level security;
alter table parcel_handoff_signatures force row level security;
create policy community_isolation on parcel_handoff_signatures
  using (community_id = app_current_community()) with check (community_id = app_current_community());
grant select, insert on parcel_handoff_signatures to surpass_app;
create trigger parcel_handoff_signatures_no_change before update or delete on parcel_handoff_signatures
  for each row execute function forbid_change();
create trigger parcel_handoff_signatures_no_truncate before truncate on parcel_handoff_signatures
  for each statement execute function forbid_change();
