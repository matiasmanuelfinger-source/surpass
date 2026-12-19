-- Infracciones al reglamento: la guardia o la administración labran el acta contra una UF, los
-- residentes de esa UF mandan un descargo (uno solo) y la administración la resuelve una vez:
-- multa con monto, apercibimiento o anulada.
--
-- Nada se edita ni se borra. El estado sale de si hay resolución y descargo.

create table infractions (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  lot_id uuid not null,
  category text not null check (category in ('noise', 'speeding', 'pets', 'works', 'waste', 'parking', 'other')),
  occurred_at timestamptz not null,
  place text check (place is null or char_length(trim(place)) between 1 and 120),
  description text not null check (char_length(trim(description)) between 1 and 2000),
  plate text check (plate is null or char_length(plate) between 1 and 12),
  reported_by uuid not null references users (id),
  reported_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (lot_id, community_id) references lots (id, community_id),
  unique (id, community_id)
);
create index infractions_lot_idx on infractions (community_id, lot_id, occurred_at desc);
create index infractions_occurred_idx on infractions (community_id, occurred_at desc);

create table infraction_appeals (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  infraction_id uuid not null unique,
  text text not null check (char_length(trim(text)) between 1 and 2000),
  author_user uuid not null references users (id),
  author_name text not null,
  created_at timestamptz not null default now(),
  foreign key (infraction_id, community_id) references infractions (id, community_id)
);

create table infraction_decisions (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  infraction_id uuid not null unique,
  outcome text not null check (outcome in ('fined', 'warning', 'dismissed')),
  -- Solo la multa lleva monto, en pesos.
  fine_amount numeric(12, 2) check (fine_amount is null or fine_amount > 0),
  reason text not null check (char_length(trim(reason)) between 1 and 1000),
  decided_by uuid not null references users (id),
  decided_by_name text not null,
  decided_at timestamptz not null default now(),
  foreign key (infraction_id, community_id) references infractions (id, community_id),
  check ((outcome = 'fined') = (fine_amount is not null))
);

do $$
declare
  t text;
begin
  foreach t in array array['infractions', 'infraction_appeals', 'infraction_decisions'] loop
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
