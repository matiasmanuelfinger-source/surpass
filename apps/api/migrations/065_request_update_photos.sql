-- Fotos en cada mensaje de un pedido: hasta 3 JPEG por mensaje, como las del pedido.
alter table request_updates add constraint request_updates_id_community_key unique (id, community_id);

create table request_update_photos (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  update_id uuid not null,
  position smallint not null check (position between 1 and 3),
  content bytea not null check (octet_length(content) between 1 and 400000),
  created_at timestamptz not null default now(),
  foreign key (update_id, community_id) references request_updates (id, community_id),
  unique (update_id, position)
);

alter table request_update_photos enable row level security;
alter table request_update_photos force row level security;
create policy community_isolation on request_update_photos
  using (community_id = app_current_community()) with check (community_id = app_current_community());
grant select, insert on request_update_photos to surpass_app;
create trigger request_update_photos_no_change before update or delete on request_update_photos
  for each row execute function forbid_change();
create trigger request_update_photos_no_truncate before truncate on request_update_photos
  for each statement execute function forbid_change();
