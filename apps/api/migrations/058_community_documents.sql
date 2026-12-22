-- Documentos del barrio: reglamento, formularios, actas de asamblea y otros.
--
-- Los carga la administración (PDF o foto de hasta 2 MB, guardados en la base) y los lee la gente
-- del barrio: cada uno dice si es para los vecinos, para el personal y la guardia, o para todos.
-- No se editan ni se borran: uno viejo se retira con motivo y queda en la historia.

create table community_documents (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  title text not null check (char_length(trim(title)) between 1 and 120),
  category text not null check (category in ('rules', 'form', 'meeting_minutes', 'other')),
  audience text not null check (audience in ('residents', 'staff', 'all')),
  description text check (description is null or char_length(description) <= 500),
  file_name text check (file_name is null or char_length(file_name) <= 200),
  content_type text not null check (content_type in ('application/pdf', 'image/jpeg')),
  content bytea not null check (octet_length(content) between 1 and 2000000),
  uploaded_by uuid not null references users (id),
  uploaded_by_name text not null check (char_length(trim(uploaded_by_name)) > 0),
  uploaded_at timestamptz not null default now(),
  unique (id, community_id)
);
create index community_documents_community_idx on community_documents (community_id, uploaded_at desc);

create table community_document_withdrawals (
  document_id uuid primary key,
  community_id uuid not null references communities (id),
  reason text not null check (char_length(trim(reason)) between 1 and 500),
  withdrawn_by uuid not null references users (id),
  withdrawn_by_name text not null check (char_length(trim(withdrawn_by_name)) > 0),
  withdrawn_at timestamptz not null default now(),
  foreign key (document_id, community_id) references community_documents (id, community_id)
);

do $$
declare
  t text;
begin
  foreach t in array array['community_documents', 'community_document_withdrawals'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
    execute format('create trigger %I before update or delete on %I for each row execute function forbid_change()', t || '_no_change', t);
    execute format('create trigger %I before truncate on %I for each statement execute function forbid_change()', t || '_no_truncate', t);
    execute format('grant select, insert on %I to surpass_app', t);
  end loop;
end $$;
