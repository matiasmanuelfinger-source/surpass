-- Fotos del descargo: hasta 3 JPEG por acta (el descargo es uno por acta), como las del acta.
create table infraction_appeal_photos (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  infraction_id uuid not null,
  position smallint not null check (position between 1 and 3),
  content bytea not null check (octet_length(content) between 1 and 400000),
  created_at timestamptz not null default now(),
  foreign key (infraction_id, community_id) references infractions (id, community_id),
  unique (infraction_id, position)
);

alter table infraction_appeal_photos enable row level security;
alter table infraction_appeal_photos force row level security;
create policy community_isolation on infraction_appeal_photos
  using (community_id = app_current_community()) with check (community_id = app_current_community());
grant select, insert on infraction_appeal_photos to surpass_app;
create trigger infraction_appeal_photos_no_change before update or delete on infraction_appeal_photos
  for each row execute function forbid_change();
create trigger infraction_appeal_photos_no_truncate before truncate on infraction_appeal_photos
  for each statement execute function forbid_change();
