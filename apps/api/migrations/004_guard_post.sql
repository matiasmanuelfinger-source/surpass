-- Puesto de guardia: turnos, consultas al lote, movimientos de acceso y fotos.
--
-- Un movimiento nunca se modifica ni se borra: una corrección es una fila nueva que apunta a la
-- anterior. Lo mismo vale para las consultas (ahí queda quién autorizó o rechazó una visita) y
-- para las fotos. La API solo tiene permiso de lectura y alta sobre esas tablas, y un disparador
-- frena los cambios aunque los intente el dueño del esquema.

alter table guard_posts add constraint guard_posts_id_community_key unique (id, community_id);

create function forbid_change() returns trigger
  language plpgsql
  as $$
begin
  raise exception '% es de solo agregado: no admite cambios ni borrado', tg_table_name;
end $$;

-- Texto para comparar nombres en el puesto: sin mayúsculas, sin acentos y con un solo espacio
-- entre palabras, que es como escribe un guardia apurado.
create function search_text(value text) returns text
  language sql immutable
  as $$
  select regexp_replace(
    translate(lower(trim(value)), 'áàäâéèëêíìïîóòöôúùüûñç', 'aaaaeeeeiiiioooouuuunc'),
    '\s+', ' ', 'g')
$$;

-- Turno: un guardia a cargo de un puesto, desde que lo toma hasta que lo cierra.
create table shifts (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  guard_post_id uuid not null,
  user_id uuid not null references users (id),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  foreign key (guard_post_id, community_id) references guard_posts (id, community_id),
  unique (id, community_id),
  check (ended_at is null or ended_at >= started_at)
);
create unique index shifts_one_open_per_user on shifts (community_id, user_id) where ended_at is null;
create index shifts_started_idx on shifts (community_id, started_at desc);

-- Consulta al lote por una visita sin autorización previa. En esta etapa el guardia llama por
-- teléfono y deja asentado qué residente respondió y qué dijo.
create table consultations (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  lot_id uuid not null,
  -- Si la visita ya figura en el padrón (por ejemplo, con un vínculo vencido).
  person_id uuid,
  visitor_name text not null check (length(trim(visitor_name)) > 0),
  visitor_document text check (visitor_document ~ '^[0-9A-Z]{5,15}$'),
  channel text not null default 'phone' check (channel in ('phone')),
  outcome text not null check (outcome in ('approved', 'rejected')),
  answered_by_person_id uuid not null,
  -- Copia del nombre de quien respondió, para que el registro se lea igual aunque cambie el padrón.
  answered_by_name text not null check (length(trim(answered_by_name)) > 0),
  shift_id uuid not null,
  guard_user_id uuid not null references users (id),
  created_at timestamptz not null default now(),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (person_id, community_id) references persons (id, community_id),
  foreign key (answered_by_person_id, community_id) references persons (id, community_id),
  foreign key (shift_id, community_id) references shifts (id, community_id),
  unique (id, community_id)
);
create index consultations_lot_idx on consultations (lot_id, created_at desc);
create index consultations_created_idx on consultations (community_id, created_at desc);

create table movements (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  -- Primer registro de la cadena de correcciones. En un movimiento original es su propio id.
  origin_id uuid not null,
  direction text not null check (direction in ('entry', 'exit')),
  -- Cuándo pasó en el puesto. Una corrección conserva la hora del hecho original.
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  shift_id uuid not null,
  guard_post_id uuid not null,
  guard_user_id uuid not null references users (id),
  method text not null check (method in ('manual', 'dni_scan', 'regularization')),
  category text not null check (category in ('resident', 'employee', 'provider', 'visit', 'delivery', 'service')),
  person_id uuid,
  -- Copia de los datos de la persona al momento del hecho.
  full_name text not null check (length(trim(full_name)) > 0),
  document_number text check (document_number ~ '^[0-9A-Z]{5,15}$'),
  lot_id uuid not null,
  plate text check (plate ~ '^[A-Z0-9]{5,8}$'),
  companions integer not null default 0 check (companions between 0 and 50),
  notes text,
  -- Por qué se permitió el ingreso: vínculo vigente en el padrón, aprobación de un residente
  -- o decisión de un supervisor después de un rechazo.
  basis text check (basis in ('registry', 'consultation', 'override')),
  consultation_id uuid,
  override_reason text,
  -- Permanencia máxima de un delivery o servicio, fijada al entrar.
  max_stay_minutes integer check (max_stay_minutes > 0),
  -- En un egreso: la cadena del ingreso que cierra. Nulo cuando sale un residente.
  entry_origin_id uuid,
  corrects_movement_id uuid,
  correction_reason text,
  corrected_by_user_id uuid references users (id),
  voided boolean not null default false,
  foreign key (origin_id, community_id) references movements (id, community_id),
  foreign key (shift_id, community_id) references shifts (id, community_id),
  foreign key (guard_post_id, community_id) references guard_posts (id, community_id),
  foreign key (person_id, community_id) references persons (id, community_id),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (consultation_id, community_id) references consultations (id, community_id),
  foreign key (entry_origin_id, community_id) references movements (id, community_id),
  foreign key (corrects_movement_id, community_id) references movements (id, community_id),
  unique (id, community_id),
  constraint movements_origin check (corrects_movement_id is not null or origin_id = id),
  constraint movements_basis check (
    (direction = 'entry' and basis is not null) or (direction = 'exit' and basis is null)
  ),
  constraint movements_basis_detail check (
    (basis is distinct from 'consultation' or consultation_id is not null)
    and (basis is distinct from 'override'
         or (consultation_id is not null and length(trim(coalesce(override_reason, ''))) > 0))
  ),
  constraint movements_exit_link check (direction = 'exit' or entry_origin_id is null),
  constraint movements_correction check (
    (corrects_movement_id is null and correction_reason is null and corrected_by_user_id is null and not voided)
    or (corrects_movement_id is not null
        and length(trim(coalesce(correction_reason, ''))) > 0
        and corrected_by_user_id is not null)
  )
);
-- Cada movimiento se corrige una sola vez; para volver a corregir se corrige la corrección.
create unique index movements_one_correction on movements (corrects_movement_id)
  where corrects_movement_id is not null;
create index movements_occurred_idx on movements (community_id, occurred_at desc);
create index movements_origin_idx on movements (origin_id);
create index movements_entry_origin_idx on movements (entry_origin_id) where entry_origin_id is not null;
create index movements_person_idx on movements (person_id) where person_id is not null;
create index movements_document_idx on movements (community_id, document_number) where document_number is not null;

-- Foto tomada en el puesto, asociada al primer registro del ingreso.
create table movement_photos (
  movement_id uuid primary key,
  community_id uuid not null references communities (id),
  content bytea not null check (octet_length(content) between 1 and 400000),
  created_at timestamptz not null default now(),
  foreign key (movement_id, community_id) references movements (id, community_id)
);

do $$
declare
  t text;
begin
  foreach t in array array['shifts', 'consultations', 'movements', 'movement_photos'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
  end loop;

  foreach t in array array['consultations', 'movements', 'movement_photos'] loop
    execute format('create trigger %I before update or delete on %I for each row execute function forbid_change()', t || '_no_change', t);
    execute format('create trigger %I before truncate on %I for each statement execute function forbid_change()', t || '_no_truncate', t);
    execute format('grant select, insert on %I to surpass_app', t);
  end loop;
end $$;

-- Un turno se abre y se cierra, pero no se borra.
grant select, insert, update on shifts to surpass_app;
