-- Pedidos y reclamos: un residente vigente le escribe a la administración por su UF y la
-- administración (o su personal, o la intendencia) contesta hasta resolverlo o rechazarlo.
--
-- Nada se edita ni se borra: el pedido es una conversación de solo agregado. El estado sale del
-- último mensaje que cambió el estado; sin ninguno, el pedido está abierto.

create table requests (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  lot_id uuid not null,
  category text not null check (category in ('maintenance', 'security', 'administration', 'neighbors', 'other')),
  title text not null check (char_length(trim(title)) between 1 and 120),
  description text not null check (char_length(trim(description)) between 1 and 2000),
  created_by uuid not null references users (id),
  person_id uuid not null,
  created_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (person_id, community_id) references persons (id, community_id),
  unique (id, community_id)
);
create index requests_lot_idx on requests (community_id, lot_id, created_at desc);
create index requests_created_idx on requests (community_id, created_at desc);

create table request_updates (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  request_id uuid not null,
  message text not null check (char_length(trim(message)) between 1 and 2000),
  -- Solo la administración cambia el estado; un mensaje del vecino lo deja como estaba.
  status_to text check (status_to in ('open', 'in_progress', 'resolved', 'rejected')),
  from_staff boolean not null,
  author_user uuid not null references users (id),
  author_name text not null,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (request_id, community_id) references requests (id, community_id),
  check (from_staff or status_to is null)
);
create index request_updates_request_idx on request_updates (community_id, request_id, created_at, id);

do $$
declare
  t text;
begin
  foreach t in array array['requests', 'request_updates'] loop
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
