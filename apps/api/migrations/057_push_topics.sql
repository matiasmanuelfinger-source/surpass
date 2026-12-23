-- Qué avisos recibe cada persona en el teléfono.
--
-- De fábrica llegan todos. Cada uno apaga desde Mi cuenta los que no quiere (paquetes, pedidos,
-- comunicados, expensas, reservas, votaciones, infracciones). La consulta de la guardia y las
-- emergencias no se apagan. Tabla de plataforma, como push_subscriptions: vale en todos sus barrios.

create table push_muted_topics (
  user_id uuid not null references users (id),
  topic text not null check (topic in ('parcels', 'requests', 'announcements', 'fees', 'bookings', 'polls', 'infractions')),
  created_at timestamptz not null default now(),
  primary key (user_id, topic)
);

grant select, insert, delete on push_muted_topics to surpass_app;

-- Comunicados ya avisados. Uno de ahora se anota al publicarlo; uno programado, cuando la API ve
-- que llegó su hora (revisa cada minuto). Así ninguno avisa dos veces. De solo agregado.
create table announcement_notices (
  announcement_id uuid primary key,
  community_id uuid not null references communities (id),
  sent_at timestamptz not null default now(),
  foreign key (announcement_id, community_id) references announcements (id, community_id)
);
alter table announcement_notices enable row level security;
alter table announcement_notices force row level security;
create policy community_isolation on announcement_notices
  using (community_id = app_current_community()) with check (community_id = app_current_community());
create trigger announcement_notices_no_change before update or delete on announcement_notices
  for each row execute function forbid_change();
create trigger announcement_notices_no_truncate before truncate on announcement_notices
  for each statement execute function forbid_change();
grant select, insert on announcement_notices to surpass_app;
