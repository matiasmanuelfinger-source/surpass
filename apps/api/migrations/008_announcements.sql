-- Comunicados de la administración a los vecinos.
--
-- Un comunicado se publica en el momento o queda programado para una fecha. Una vez escrito no se
-- cambia ni se borra: si hay un error se retira (queda la constancia de quién y cuándo) y se
-- publica otro. Cada vecino que lo abre deja una constancia de lectura, una sola.
-- El estado (programado, publicado, retirado) no se guarda: sale de las fechas y del retiro.

create table announcements (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  author_user_id uuid not null references users (id),
  -- Copia del nombre de quien publicó, para que se lea igual aunque cambie la cuenta.
  author_name text not null check (length(trim(author_name)) > 0),
  title text not null check (length(trim(title)) between 1 and 120),
  body text not null check (length(trim(body)) between 1 and 5000),
  created_at timestamptz not null default now(),
  -- Desde cuándo lo ven los vecinos. Igual a `created_at` cuando se publica en el momento.
  publish_at timestamptz not null default now(),
  constraint announcements_publish_after_created check (publish_at >= created_at),
  unique (id, community_id)
);
create index announcements_publish_idx on announcements (community_id, publish_at desc);

create table announcement_withdrawals (
  announcement_id uuid primary key,
  community_id uuid not null references communities (id),
  withdrawn_by_user_id uuid not null references users (id),
  withdrawn_by_name text not null check (length(trim(withdrawn_by_name)) > 0),
  withdrawn_at timestamptz not null default now(),
  foreign key (announcement_id, community_id) references announcements (id, community_id)
);

create table announcement_reads (
  announcement_id uuid not null,
  user_id uuid not null references users (id),
  community_id uuid not null references communities (id),
  read_at timestamptz not null default now(),
  primary key (announcement_id, user_id),
  foreign key (announcement_id, community_id) references announcements (id, community_id)
);

do $$
declare
  t text;
begin
  foreach t in array array['announcements', 'announcement_withdrawals', 'announcement_reads'] loop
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
