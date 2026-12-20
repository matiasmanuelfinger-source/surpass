-- Ficha de terceros: empleados, proveedores y contratistas del padrón.
--
-- Como en el puesto de OpenKey, la guardia ve al llegar qué tarea hace la persona, para qué empresa
-- trabaja y cómo se portó antes. La administración carga la tarea, la empresa y el CUIT, y guarda
-- los papeles que pide el barrio (certificado de antecedentes, licencia de conducir, monotributo)
-- en PDF o foto: todo lo cargado queda, vencido o vigente, como los seguros.
--
-- Las notas de comportamiento las escriben la administración y la guardia, con un semáforo
-- (bien, regular, mal). No se editan ni se borran: el semáforo de hoy es el de la última nota.

alter table persons
  add column trade text check (trade ~ '^[a-z_]{2,40}$'),
  add column company text check (char_length(trim(company)) between 1 and 120),
  add column tax_id text check (tax_id ~ '^[0-9]{11}$');

create table person_documents (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  person_id uuid not null,
  kind text not null check (kind in ('background_check', 'driver_license', 'monotributo')),
  -- El certificado de antecedentes vale por su fecha de emisión; la licencia y el monotributo, por
  -- su vencimiento.
  issued_on date,
  valid_until date,
  file_name text check (char_length(file_name) between 1 and 200),
  content_type text not null check (content_type in ('application/pdf', 'image/jpeg')),
  content bytea not null check (octet_length(content) between 1 and 2000000),
  uploaded_by uuid not null references users (id),
  uploaded_by_name text not null,
  uploaded_at timestamptz not null default now(),
  foreign key (person_id, community_id) references persons (id, community_id),
  check (case when kind = 'background_check' then issued_on is not null else valid_until is not null end)
);
create index person_documents_person_idx on person_documents (community_id, person_id, kind, uploaded_at desc);

create table person_notes (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  person_id uuid not null,
  rating text not null check (rating in ('good', 'fair', 'bad')),
  note text not null check (char_length(trim(note)) between 1 and 500),
  author_id uuid not null references users (id),
  author_name text not null,
  created_at timestamptz not null default now(),
  foreign key (person_id, community_id) references persons (id, community_id)
);
create index person_notes_person_idx on person_notes (community_id, person_id, created_at desc);

do $$
declare
  t text;
begin
  foreach t in array array['person_documents', 'person_notes'] loop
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
