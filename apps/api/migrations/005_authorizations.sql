-- Invitaciones y autorizaciones permanentes: quién puede entrar a qué lote sin que la guardia
-- tenga que consultar. Las crea un residente desde el portal.
--
-- Una autorización se anula, no se borra: los ingresos que permitió siguen apuntando a ella.

create table authorizations (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  lot_id uuid not null,
  -- single: un día y un ingreso. range: desde y hasta, sin tope de ingresos.
  -- permanent: ciertos días de la semana en un horario, con o sin fecha de fin.
  kind text not null check (kind in ('single', 'range', 'permanent')),
  category text not null default 'visit' check (category in ('visit', 'delivery', 'service', 'employee', 'provider')),
  guest_name text not null check (length(trim(guest_name)) > 0),
  guest_document text check (guest_document ~ '^[0-9A-Z]{5,15}$'),
  plate text check (plate ~ '^[A-Z0-9]{5,8}$'),
  companions integer not null default 0 check (companions between 0 and 50),
  notes text,
  -- Fechas en hora de Argentina.
  valid_from date not null,
  valid_until date,
  -- Días de la semana en que vale una permanente: 1 es lunes y 7 es domingo.
  weekdays smallint[],
  time_from time,
  time_until time,
  max_uses integer check (max_uses > 0),
  created_by_user_id uuid not null references users (id),
  created_by_person_id uuid not null,
  -- Copia del nombre de quien invitó, para que el registro se lea igual aunque cambie el padrón.
  created_by_name text not null check (length(trim(created_by_name)) > 0),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by_user_id uuid references users (id),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (created_by_person_id, community_id) references persons (id, community_id),
  unique (id, community_id),
  -- Cada comparación lleva su "is not null": un check con resultado nulo se da por cumplido.
  constraint authorizations_shape check (
    (kind = 'single' and valid_until is not null and valid_until = valid_from
       and max_uses is not null and max_uses = 1
       and weekdays is null and time_from is null and time_until is null)
    or (kind = 'range' and valid_until is not null and valid_until >= valid_from and max_uses is null
       and weekdays is null and time_from is null and time_until is null)
    or (kind = 'permanent' and (valid_until is null or valid_until >= valid_from) and max_uses is null
       and weekdays is not null and cardinality(weekdays) between 1 and 7 and weekdays <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]
       and time_from is not null and time_until is not null)
  ),
  constraint authorizations_revocation check ((revoked_at is null) = (revoked_by_user_id is null))
);
create index authorizations_lot_idx on authorizations (lot_id, valid_from desc);
create index authorizations_document_idx on authorizations (community_id, guest_document) where guest_document is not null;
create index authorizations_dates_idx on authorizations (community_id, valid_from, valid_until);

-- Credencial: lo que el invitado muestra en el puesto. Hoy es un código QR firmado; el código no
-- lleva datos personales, solo este identificador, el barrio y el vencimiento.
create table credentials (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  authorization_id uuid not null,
  kind text not null default 'qr' check (kind in ('qr')),
  created_at timestamptz not null default now(),
  foreign key (authorization_id, community_id) references authorizations (id, community_id),
  unique (id, community_id)
);
create index credentials_authorization_idx on credentials (authorization_id);

do $$
declare
  t text;
begin
  foreach t in array array['authorizations', 'credentials'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
  end loop;
end $$;

grant select, insert, update on authorizations to surpass_app;
grant select, insert on credentials to surpass_app;

-- Un ingreso puede apoyarse en una autorización. Si el DNI o la patente no coinciden con lo que
-- declaró quien invitó, el guardia puede seguir y el movimiento queda marcado para el supervisor.
alter table movements add column authorization_id uuid;
alter table movements add column review_flags text[] not null default '{}'
  check (review_flags <@ array['document_mismatch', 'plate_mismatch']);
alter table movements add constraint movements_authorization_fkey
  foreign key (authorization_id, community_id) references authorizations (id, community_id);
create index movements_authorization_idx on movements (authorization_id) where authorization_id is not null;

alter table movements drop constraint movements_method_check;
alter table movements add constraint movements_method_check
  check (method in ('manual', 'dni_scan', 'regularization', 'qr'));

alter table movements drop constraint movements_basis_check;
alter table movements add constraint movements_basis_check
  check (basis in ('registry', 'consultation', 'override', 'authorization'));

alter table movements drop constraint movements_basis_detail;
alter table movements add constraint movements_basis_detail check (
  (basis is distinct from 'consultation' or consultation_id is not null)
  and (basis is distinct from 'override'
       or (consultation_id is not null and length(trim(coalesce(override_reason, ''))) > 0))
  and ((basis is not distinct from 'authorization') = (authorization_id is not null))
);
