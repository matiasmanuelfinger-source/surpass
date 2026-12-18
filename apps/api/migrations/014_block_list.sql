-- Lista de bloqueo del barrio: personas o vehículos que no pueden entrar.
--
-- Un bloqueo no se edita ni se borra: se levanta con una fila en `block_list_lifts`, con quién y
-- por qué. Rige mientras no esté levantado y no haya pasado su fecha de fin, si tiene. Se
-- reconoce por la ficha del padrón, el documento o la patente; con solo el nombre no se frena a
-- nadie, porque dos personas pueden llamarse igual.

create table block_list_entries (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  person_id uuid,
  full_name text not null check (length(trim(full_name)) > 0),
  document_number text check (document_number ~ '^[0-9A-Z]{5,15}$'),
  plate text check (plate ~ '^[A-Z0-9]{5,8}$'),
  reason text not null check (length(trim(reason)) > 0),
  valid_until date,
  created_by uuid not null references users (id),
  created_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (person_id, community_id) references persons (id, community_id),
  unique (id, community_id),
  check (person_id is not null or document_number is not null or plate is not null)
);
create index block_list_entries_document_idx on block_list_entries (community_id, document_number);
create index block_list_entries_plate_idx on block_list_entries (community_id, plate);
create index block_list_entries_person_idx on block_list_entries (person_id);

create table block_list_lifts (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  entry_id uuid not null unique,
  lifted_by uuid not null references users (id),
  lifted_by_name text not null,
  reason text not null check (length(trim(reason)) > 0),
  created_at timestamptz not null default now(),
  foreign key (entry_id, community_id) references block_list_entries (id, community_id)
);

do $$
declare
  t text;
begin
  foreach t in array array['block_list_entries', 'block_list_lifts'] loop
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
