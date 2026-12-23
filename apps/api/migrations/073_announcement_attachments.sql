-- Adjunto del comunicado: un PDF o una foto que se carga al publicarlo y no se cambia.
create table announcement_attachments (
  announcement_id uuid primary key references announcements (id),
  community_id uuid not null references communities (id),
  file_name text check (file_name is null or char_length(file_name) <= 200),
  content_type text not null check (content_type in ('application/pdf', 'image/jpeg')),
  content bytea not null check (octet_length(content) between 1 and 2000000),
  created_at timestamptz not null default now()
);

alter table announcement_attachments enable row level security;
alter table announcement_attachments force row level security;
create policy community_isolation on announcement_attachments
  using (community_id = app_current_community()) with check (community_id = app_current_community());
create trigger announcement_attachments_no_change before update or delete on announcement_attachments
  for each row execute function forbid_change();
create trigger announcement_attachments_no_truncate before truncate on announcement_attachments
  for each statement execute function forbid_change();
grant select, insert on announcement_attachments to surpass_app;
