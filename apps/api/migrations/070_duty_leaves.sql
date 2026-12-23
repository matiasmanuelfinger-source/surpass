-- Francos y licencias de la guardia: días en que una persona no trabaja. Ese día no se le cargan
-- turnos, al copiar la semana se saltea y un turno que ya tenía no cuenta como falta. Como un
-- turno del cuadrante, no se edita: se quita (`cancelled_at`) y se carga otro.
create table duty_leaves (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  user_id uuid not null references users (id),
  kind text not null check (kind in ('day_off', 'vacation', 'sick', 'other')),
  from_date date not null,
  to_date date not null,
  note text check (note is null or char_length(note) between 1 and 300),
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid references users (id),
  check (to_date >= from_date and to_date - from_date < 90),
  check ((cancelled_at is null) = (cancelled_by is null)),
  constraint duty_leaves_no_overlap exclude using gist (
    community_id with =,
    user_id with =,
    daterange(from_date, to_date, '[]') with &&
  ) where (cancelled_at is null)
);
create index duty_leaves_user_idx on duty_leaves (community_id, user_id, from_date);

alter table duty_leaves enable row level security;
alter table duty_leaves force row level security;
create policy community_isolation on duty_leaves
  using (community_id = app_current_community()) with check (community_id = app_current_community());

grant select, insert on duty_leaves to surpass_app;
grant update (cancelled_at, cancelled_by) on duty_leaves to surpass_app;

create trigger duty_leaves_no_delete before delete on duty_leaves for each row execute function forbid_change();
create trigger duty_leaves_no_truncate before truncate on duty_leaves for each statement execute function forbid_change();

-- Un turno que cubre el de otra persona dice a cuál reemplaza (ese queda quitado).
alter table duty_slots add constraint duty_slots_id_community_key unique (id, community_id);
alter table duty_slots add column replaces_slot_id uuid;
alter table duty_slots add constraint duty_slots_replaces_fk
  foreign key (replaces_slot_id, community_id) references duty_slots (id, community_id);
