-- Libro de novedades de la guardia y traspaso de turno.
--
-- Una novedad se escribe durante un turno, en un puesto, y queda como en un libro foliado: no se
-- cambia ni se borra. Para aclarar algo se escribe otra novedad. El traspaso de turno es la
-- constancia, guardada en el turno que entra, de que leyó lo que dejó el turno anterior del puesto.

create table logbook_entries (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  shift_id uuid not null,
  guard_post_id uuid not null,
  author_user_id uuid not null references users (id),
  -- Copia del nombre de quien escribió, para que el libro se lea igual aunque cambie la cuenta.
  author_name text not null check (length(trim(author_name)) > 0),
  -- 'handover' es la nota que el guardia deja al cerrar el turno para el que sigue.
  kind text not null check (kind in ('general', 'incident', 'maintenance', 'handover')),
  body text not null check (length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  foreign key (shift_id, community_id) references shifts (id, community_id),
  foreign key (guard_post_id, community_id) references guard_posts (id, community_id),
  unique (id, community_id)
);
create index logbook_entries_created_idx on logbook_entries (community_id, created_at desc);
create index logbook_entries_shift_idx on logbook_entries (shift_id, created_at);

create table logbook_photos (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  entry_id uuid not null,
  position smallint not null check (position between 1 and 3),
  content bytea not null check (octet_length(content) between 1 and 400000),
  created_at timestamptz not null default now(),
  foreign key (entry_id, community_id) references logbook_entries (id, community_id),
  unique (entry_id, position)
);

do $$
declare
  t text;
begin
  foreach t in array array['logbook_entries', 'logbook_photos'] loop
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

-- Traspaso: qué turno le dejó el puesto a este y cuándo el guardia dejó constancia de haberlo leído.
alter table shifts
  add column handover_from_shift_id uuid,
  add column handover_read_at timestamptz,
  add constraint shifts_handover_from_fkey
    foreign key (handover_from_shift_id, community_id) references shifts (id, community_id),
  add constraint shifts_handover_complete
    check ((handover_from_shift_id is null) = (handover_read_at is null));
