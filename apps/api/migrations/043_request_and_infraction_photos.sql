-- Fotos en los pedidos y en las actas.
--
-- El vecino adjunta hasta 3 fotos al abrir un pedido (la pérdida, el pozo) y quien labra un acta,
-- hasta 3 como prueba. Son JPEG de hasta 400 KB, como las del puesto, y se sirven solo por la API.
-- Como el pedido y el acta, no se editan ni se borran.

create table request_photos (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  request_id uuid not null,
  position smallint not null check (position between 1 and 3),
  content bytea not null check (octet_length(content) between 1 and 400000),
  created_at timestamptz not null default now(),
  foreign key (request_id, community_id) references requests (id, community_id),
  unique (request_id, position)
);

create table infraction_photos (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  infraction_id uuid not null,
  position smallint not null check (position between 1 and 3),
  content bytea not null check (octet_length(content) between 1 and 400000),
  created_at timestamptz not null default now(),
  foreign key (infraction_id, community_id) references infractions (id, community_id),
  unique (infraction_id, position)
);

do $$
declare
  t text;
begin
  foreach t in array array['request_photos', 'infraction_photos'] loop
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
