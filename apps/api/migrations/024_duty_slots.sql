-- Presentismo: el cuadrante de la guardia. Cada fila es un turno previsto de una persona, en un
-- puesto o sin puesto (el rondín), con su hora de entrada y de salida. Lo que pasó de verdad no
-- se guarda acá: sale de los turnos (`shifts`) que la guardia abrió y cerró.
--
-- Un turno previsto no se edita: se quita del cuadrante (`cancelled_at`) y se carga otro.

create table duty_slots (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  user_id uuid not null references users (id),
  guard_post_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  created_by uuid not null references users (id),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid references users (id),
  foreign key (guard_post_id, community_id) references guard_posts (id, community_id),
  check (ends_at > starts_at and ends_at - starts_at <= interval '24 hours'),
  check ((cancelled_at is null) = (cancelled_by is null)),
  -- Una persona no tiene dos turnos previstos que se pisen.
  constraint duty_slots_no_overlap exclude using gist (
    community_id with =,
    user_id with =,
    tstzrange(starts_at, ends_at) with &&
  ) where (cancelled_at is null)
);
create index duty_slots_starts_idx on duty_slots (community_id, starts_at);

alter table duty_slots enable row level security;
alter table duty_slots force row level security;
create policy community_isolation on duty_slots
  using (community_id = app_current_community()) with check (community_id = app_current_community());

grant select, insert on duty_slots to surpass_app;
grant update (cancelled_at, cancelled_by) on duty_slots to surpass_app;

create trigger duty_slots_no_delete before delete on duty_slots for each row execute function forbid_change();
create trigger duty_slots_no_truncate before truncate on duty_slots for each statement execute function forbid_change();
