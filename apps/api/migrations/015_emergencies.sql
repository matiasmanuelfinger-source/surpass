-- Botón de emergencias: un residente avisa desde el portal y la guardia la atiende.
--
-- Nada se edita ni se borra. El estado sale de las filas que se van agregando: sin atención está
-- abierta; con atención, alguien va en camino; con cierre, terminó (atendida, falsa alarma o
-- cancelada por el vecino). Una emergencia se toma una sola vez y se cierra una sola vez.

create table emergencies (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  lot_id uuid not null,
  kind text not null check (kind in ('medical', 'security', 'fire', 'other')),
  note text check (note is null or length(note) <= 300),
  raised_by uuid not null references users (id),
  raised_by_person_id uuid not null,
  raised_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (raised_by_person_id, community_id) references persons (id, community_id),
  unique (id, community_id)
);
create index emergencies_lot_idx on emergencies (community_id, lot_id, created_at desc);
create index emergencies_created_idx on emergencies (community_id, created_at desc);

create table emergency_acknowledgements (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  emergency_id uuid not null unique,
  user_id uuid not null references users (id),
  user_name text not null,
  shift_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (emergency_id, community_id) references emergencies (id, community_id),
  foreign key (shift_id, community_id) references shifts (id, community_id)
);

create table emergency_closures (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id) on delete cascade,
  emergency_id uuid not null unique,
  closed_by uuid not null references users (id),
  closed_by_name text not null,
  outcome text not null check (outcome in ('attended', 'false_alarm', 'cancelled')),
  notes text check (notes is null or length(notes) <= 1000),
  created_at timestamptz not null default now(),
  foreign key (emergency_id, community_id) references emergencies (id, community_id),
  check (outcome = 'cancelled' or length(trim(notes)) > 0)
);

do $$
declare
  t text;
begin
  foreach t in array array['emergencies', 'emergency_acknowledgements', 'emergency_closures'] loop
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
