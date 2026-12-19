-- Expensas: la cuenta corriente de cada UF. La administración liquida el mes con el monto de cada
-- UF (fee_periods y un movimiento 'fee' por UF), registra los pagos y anula con motivo lo cargado
-- por error (un movimiento 'reversal' que apunta al original). Una multa resuelta suma un
-- movimiento 'fine'.
--
-- Nada se edita ni se borra. El saldo de una UF es la suma de sus movimientos: lo que debe va en
-- positivo y lo que pagó en negativo.

create table fee_periods (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  -- Primer día del mes liquidado.
  period date not null check (extract(day from period) = 1),
  due_date date not null,
  issued_by uuid not null references users (id),
  issued_by_name text not null,
  created_at timestamptz not null default now(),
  unique (community_id, period),
  unique (id, community_id)
);

create table ledger_entries (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  lot_id uuid not null,
  kind text not null check (kind in ('fee', 'fine', 'payment', 'reversal')),
  amount numeric(12, 2) not null check (amount <> 0),
  concept text not null check (char_length(trim(concept)) between 1 and 200),
  period_id uuid,
  due_date date,
  infraction_id uuid unique,
  method text check (method in ('transfer', 'cash', 'check', 'other')),
  reference text check (reference is null or char_length(trim(reference)) between 1 and 120),
  paid_on date,
  reverses_id uuid unique,
  reason text check (reason is null or char_length(trim(reason)) between 1 and 500),
  created_by uuid not null references users (id),
  created_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (period_id, community_id) references fee_periods (id, community_id),
  foreign key (infraction_id, community_id) references infractions (id, community_id),
  unique (id, community_id),
  foreign key (reverses_id, community_id) references ledger_entries (id, community_id),
  -- Lo que se debe suma; lo que se paga resta. Una anulación lleva el signo contrario al original.
  check (kind = 'reversal' or (kind = 'payment') = (amount < 0)),
  check ((kind = 'fee') = (period_id is not null)),
  check ((kind = 'fine') = (infraction_id is not null)),
  check ((kind = 'payment') = (method is not null and paid_on is not null)),
  check ((kind = 'reversal') = (reverses_id is not null and reason is not null)),
  unique (period_id, lot_id)
);
create index ledger_entries_lot_idx on ledger_entries (community_id, lot_id, created_at desc);

do $$
declare
  t text;
begin
  foreach t in array array['fee_periods', 'ledger_entries'] loop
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
