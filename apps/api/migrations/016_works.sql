-- Obras y contratistas: la administración carga la obra de una UF (empresa, plazo, días y horario
-- de trabajo) y su personal, con el seguro al día. El puesto deja entrar a un obrero solo si la
-- obra rige, está en su horario y su seguro no venció.
--
-- Una obra y su personal no se borran: la obra se da por terminada (`closed_at`, con motivo) y un
-- obrero se quita (`removed_at`). Lo que cambia (plazo, horario, seguro) queda en la auditoría.

create table works (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  lot_id uuid not null,
  description text not null check (length(trim(description)) > 0),
  contractor text not null check (length(trim(contractor)) > 0),
  manager_name text,
  manager_phone text,
  -- Fechas en hora de Argentina.
  valid_from date not null,
  valid_until date not null check (valid_until >= valid_from),
  -- Días de trabajo: 1 es lunes y 7 es domingo.
  weekdays smallint[] not null
    check (cardinality(weekdays) between 1 and 7 and weekdays <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  time_from time not null,
  time_until time not null check (time_until > time_from),
  created_by uuid not null references users (id),
  created_by_name text not null,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by uuid references users (id),
  close_reason text,
  foreign key (lot_id, community_id) references lots (id, community_id),
  unique (id, community_id),
  check ((closed_at is null) = (close_reason is null))
);
create index works_lot_idx on works (community_id, lot_id);

create table work_workers (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  work_id uuid not null,
  full_name text not null check (length(trim(full_name)) > 0),
  document_number text not null check (document_number ~ '^[0-9A-Z]{5,15}$'),
  -- Seguro de accidentes personales o ART: sin seguro al día no entra.
  insurance_until date not null,
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references users (id),
  foreign key (work_id, community_id) references works (id, community_id),
  unique (id, community_id)
);
create unique index work_workers_once on work_workers (work_id, document_number) where removed_at is null;
create index work_workers_document_idx on work_workers (community_id, document_number);

-- El ingreso de un obrero se apoya en la obra: no hace falta consultar a la UF.
alter table movements add column work_worker_id uuid;
alter table movements add constraint movements_work_worker_fkey
  foreign key (work_worker_id, community_id) references work_workers (id, community_id);
create index movements_work_worker_idx on movements (work_worker_id) where work_worker_id is not null;

alter table movements drop constraint movements_basis_check;
alter table movements add constraint movements_basis_check
  check (basis in ('registry', 'consultation', 'override', 'authorization', 'work'));
alter table movements add constraint movements_work_detail
  check ((basis is not distinct from 'work') = (work_worker_id is not null));

do $$
declare
  t text;
begin
  foreach t in array array['works', 'work_workers'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
    execute format('grant select, insert, update on %I to surpass_app', t);
  end loop;
end $$;
