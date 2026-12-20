-- «Asistir» una lectura, como en OpenKey: cuando un equipo lee algo que no puede decidir solo, la
-- guardia completa el ingreso o la salida desde esa lectura. La asistencia ata la lectura con el
-- movimiento que registró la guardia; una lectura se asiste una sola vez y no se cambia.

create table device_read_assists (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  read_id uuid not null unique,
  movement_id uuid not null,
  user_id uuid not null references users (id),
  created_at timestamptz not null default now(),
  foreign key (read_id, community_id) references device_reads (id, community_id),
  foreign key (movement_id, community_id) references movements (id, community_id)
);

alter table device_read_assists enable row level security;
alter table device_read_assists force row level security;
create policy community_isolation on device_read_assists
  using (community_id = app_current_community()) with check (community_id = app_current_community());
grant select, insert on device_read_assists to surpass_app;
create trigger device_read_assists_no_change before update or delete on device_read_assists
  for each row execute function forbid_change();
create trigger device_read_assists_no_truncate before truncate on device_read_assists
  for each statement execute function forbid_change();
