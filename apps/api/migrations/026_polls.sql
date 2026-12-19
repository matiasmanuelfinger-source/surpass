-- Encuestas y votaciones: la administración publica una pregunta con opciones y fecha de cierre.
-- En una encuesta vota cada residente; en una votación, una vez por UF.
--
-- El voto es secreto: quién votó (poll_participations) y qué se votó (poll_ballots) se guardan
-- por separado, sin nada que los una. Nada se edita ni se borra; el estado sale de la fecha de
-- cierre y de poll_closures (la administración puede cerrar antes).

create table polls (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  title text not null check (char_length(trim(title)) between 1 and 200),
  description text check (description is null or char_length(trim(description)) between 1 and 2000),
  kind text not null check (kind in ('per_person', 'per_unit')),
  closes_at timestamptz not null,
  created_by uuid not null references users (id),
  created_by_name text not null,
  created_at timestamptz not null default now(),
  check (closes_at > created_at),
  unique (id, community_id)
);
create index polls_closes_idx on polls (community_id, closes_at desc);

create table poll_options (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  poll_id uuid not null,
  position smallint not null check (position between 1 and 10),
  label text not null check (char_length(trim(label)) between 1 and 120),
  foreign key (poll_id, community_id) references polls (id, community_id),
  unique (poll_id, position),
  unique (id, poll_id, community_id)
);

-- Quién ya votó: la UF en una votación, la persona en una encuesta.
create table poll_participations (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  poll_id uuid not null,
  lot_id uuid,
  person_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (poll_id, community_id) references polls (id, community_id),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (person_id, community_id) references persons (id, community_id)
);
create unique index poll_participations_one_per_unit on poll_participations (poll_id, lot_id) where lot_id is not null;
create unique index poll_participations_one_per_person on poll_participations (poll_id, person_id) where lot_id is null;

-- La boleta: solo la opción, sin votante ni hora.
create table poll_ballots (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  poll_id uuid not null,
  option_id uuid not null,
  foreign key (option_id, poll_id, community_id) references poll_options (id, poll_id, community_id)
);
create index poll_ballots_poll_idx on poll_ballots (poll_id, option_id);

create table poll_closures (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  poll_id uuid not null unique,
  closed_by uuid not null references users (id),
  closed_by_name text not null,
  closed_at timestamptz not null default now(),
  foreign key (poll_id, community_id) references polls (id, community_id)
);

do $$
declare
  t text;
begin
  foreach t in array array['polls', 'poll_options', 'poll_participations', 'poll_ballots', 'poll_closures'] loop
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
