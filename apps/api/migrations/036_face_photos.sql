-- Fotos del padrón para los terminales faciales.
--
-- Cada persona tiene a lo sumo una foto: un JPEG de hasta 200 KB (el tope de las bibliotecas de
-- caras de los terminales). Cambiarla reemplaza la anterior y quitarla la borra de verdad: es un
-- dato biométrico y no se guarda más de lo necesario. Lo que pasa queda en la auditoría.
create table person_photos (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  person_id uuid not null,
  content bytea not null check (octet_length(content) between 1 and 200000),
  uploaded_by uuid not null references users (id),
  uploaded_by_name text not null,
  uploaded_at timestamptz not null default now(),
  foreign key (person_id, community_id) references persons (id, community_id) on delete cascade,
  unique (person_id)
);

-- Lo que avisa el agente del barrio de cada terminal facial: a quién cargó (con qué foto), a quién
-- quitó y qué falló. De solo agregado; el estado de una persona en un equipo es su último aviso.
create table face_syncs (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  device_id uuid not null,
  person_id uuid not null,
  photo_id uuid,
  result text not null check (result in ('loaded', 'removed', 'failed')),
  message text check (char_length(message) between 1 and 300),
  simulated boolean not null default false,
  reported_at timestamptz not null default clock_timestamp(),
  foreign key (device_id, community_id) references devices (id, community_id),
  foreign key (person_id, community_id) references persons (id, community_id),
  check (result <> 'loaded' or photo_id is not null)
);
create index face_syncs_latest_idx on face_syncs (device_id, person_id, reported_at desc);

do $$
declare
  t text;
begin
  foreach t in array array['person_photos', 'face_syncs'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
  end loop;
end $$;

grant select, insert, delete on person_photos to surpass_app;
grant select, insert on face_syncs to surpass_app;
create trigger face_syncs_no_change before update or delete on face_syncs
  for each row execute function forbid_change();
create trigger face_syncs_no_truncate before truncate on face_syncs
  for each statement execute function forbid_change();
