-- Avisos a quien manda en la guardia: alguien del cuadrante no tomó su turno o una ronda
-- programada no se hizo. Cada aviso se anota para no repetirlo. De solo agregado.
create table staff_alerts (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  kind text not null check (kind in ('absence', 'missed_patrol')),
  -- Qué se avisó: el turno del cuadrante, o el recorrido con el día y la hora de la ronda.
  ref text not null check (char_length(ref) between 1 and 120),
  created_at timestamptz not null default now(),
  unique (community_id, kind, ref)
);

alter table staff_alerts enable row level security;
alter table staff_alerts force row level security;
create policy community_isolation on staff_alerts
  using (community_id = app_current_community()) with check (community_id = app_current_community());
grant select, insert on staff_alerts to surpass_app;
create trigger staff_alerts_no_change before update or delete on staff_alerts
  for each row execute function forbid_change();
create trigger staff_alerts_no_truncate before truncate on staff_alerts
  for each statement execute function forbid_change();

-- Un tema más que se puede apagar: faltas y rondas sin hacer.
alter table push_muted_topics drop constraint push_muted_topics_topic_check;
alter table push_muted_topics add constraint push_muted_topics_topic_check
  check (topic in ('parcels', 'requests', 'announcements', 'fees', 'bookings', 'polls', 'infractions', 'guard'));
