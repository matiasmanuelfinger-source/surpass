-- Seguros y ART con su archivo.
--
-- La administración guarda el PDF o la foto de la póliza de un obrero de una obra o de una persona
-- del padrón (un empleado o un proveedor de una UF), con su vencimiento. Todo lo cargado queda,
-- vencido o vigente: no se edita ni se borra. El archivo se sirve solo por la API.

create table insurance_documents (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  -- De quién es: un obrero o una persona del padrón, una de las dos.
  work_worker_id uuid,
  person_id uuid,
  insurer text check (char_length(trim(insurer)) between 1 and 120),
  policy_number text check (char_length(trim(policy_number)) between 1 and 60),
  valid_until date not null,
  file_name text check (char_length(file_name) between 1 and 200),
  content_type text not null check (content_type in ('application/pdf', 'image/jpeg')),
  content bytea not null check (octet_length(content) between 1 and 2000000),
  uploaded_by uuid not null references users (id),
  uploaded_by_name text not null,
  uploaded_at timestamptz not null default now(),
  foreign key (work_worker_id, community_id) references work_workers (id, community_id),
  foreign key (person_id, community_id) references persons (id, community_id),
  check ((work_worker_id is null) <> (person_id is null))
);
create index insurance_documents_worker_idx on insurance_documents (community_id, work_worker_id, valid_until desc);
create index insurance_documents_person_idx on insurance_documents (community_id, person_id, valid_until desc);

alter table insurance_documents enable row level security;
alter table insurance_documents force row level security;
create policy community_isolation on insurance_documents
  using (community_id = app_current_community()) with check (community_id = app_current_community());
grant select, insert on insurance_documents to surpass_app;
create trigger insurance_documents_no_change before update or delete on insurance_documents
  for each row execute function forbid_change();
create trigger insurance_documents_no_truncate before truncate on insurance_documents
  for each statement execute function forbid_change();
