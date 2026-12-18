-- Eventos con lista de invitados: un residente arma el festejo de su UF (día, horario y lista)
-- desde el portal. El puesto deja entrar a cada invitado sin consultar a la UF, desde una hora
-- antes del comienzo hasta que termina.
--
-- Un evento y sus invitados no se borran: el evento se cancela (`cancelled_at`) y a un invitado
-- se lo quita de la lista (`removed_at`). Los ingresos siguen apuntando a quien entró.

create table events (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  lot_id uuid not null,
  title text not null check (length(trim(title)) > 0),
  -- Comienzo y fin con fecha y hora: un festejo puede terminar pasada la medianoche.
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  notes text,
  created_by_user_id uuid not null references users (id),
  created_by_person_id uuid not null,
  -- Copia del nombre de quien lo armó, para que se lea igual aunque cambie el padrón.
  created_by_name text not null check (length(trim(created_by_name)) > 0),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid references users (id),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (created_by_person_id, community_id) references persons (id, community_id),
  unique (id, community_id),
  check (ends_at > starts_at and ends_at - starts_at <= interval '24 hours'),
  check ((cancelled_at is null) = (cancelled_by is null))
);
create index events_lot_idx on events (lot_id, starts_at desc);
create index events_dates_idx on events (community_id, ends_at);

create table event_guests (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  event_id uuid not null,
  -- Orden en que se cargó: varios invitados entran en la misma transacción.
  seq bigint generated always as identity,
  full_name text not null check (length(trim(full_name)) > 0),
  -- Opcional: si quien invita no lo sabe, la guardia anota el que muestra en la puerta.
  document_number text check (document_number ~ '^[0-9A-Z]{5,15}$'),
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references users (id),
  foreign key (event_id, community_id) references events (id, community_id),
  unique (id, community_id),
  check ((removed_at is null) = (removed_by is null))
);
create index event_guests_event_idx on event_guests (event_id, seq);
create unique index event_guests_once on event_guests (event_id, document_number)
  where removed_at is null and document_number is not null;
create index event_guests_document_idx on event_guests (community_id, document_number) where document_number is not null;

-- El ingreso de un invitado se apoya en el evento: no hace falta consultar a la UF.
alter table movements add column event_guest_id uuid;
alter table movements add constraint movements_event_guest_fkey
  foreign key (event_guest_id, community_id) references event_guests (id, community_id);
create index movements_event_guest_idx on movements (event_guest_id) where event_guest_id is not null;

alter table movements drop constraint movements_basis_check;
alter table movements add constraint movements_basis_check
  check (basis in ('registry', 'consultation', 'override', 'authorization', 'work', 'event'));
alter table movements add constraint movements_event_detail
  check ((basis is not distinct from 'event') = (event_guest_id is not null));

do $$
declare
  t text;
begin
  foreach t in array array['events', 'event_guests'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
    execute format('grant select, insert, update on %I to surpass_app', t);
  end loop;
end $$;
