-- Pedidos y reclamos: a quién se le asigna cada pedido. De solo agregado: vale la última fila;
-- una con assignee_id nulo lo deja sin asignar.
create table request_assignments (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  request_id uuid not null,
  assignee_id uuid references users (id),
  assignee_name text,
  assigned_by uuid not null references users (id),
  assigned_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (request_id, community_id) references requests (id, community_id),
  check ((assignee_id is null) = (assignee_name is null))
);
create index request_assignments_request_idx on request_assignments (request_id, created_at desc);

alter table request_assignments enable row level security;
alter table request_assignments force row level security;
create policy community_isolation on request_assignments
  using (community_id = app_current_community()) with check (community_id = app_current_community());
grant select, insert on request_assignments to surpass_app;
create trigger request_assignments_no_change before update or delete on request_assignments
  for each row execute function forbid_change();
create trigger request_assignments_no_truncate before truncate on request_assignments
  for each statement execute function forbid_change();
