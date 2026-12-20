-- Pago informado por el vecino: cuando paga por transferencia o depósito, el residente vigente de la
-- UF lo informa desde el portal con el comprobante (PDF o foto). No entra solo a la cuenta: la
-- administración lo revisa y lo acepta (y ahí se anota el pago en la cuenta, en la misma
-- transacción) o lo rechaza con motivo. El informe, el comprobante y la revisión no se editan ni se
-- borran; el estado sale de si hay revisión y cuál fue.

create table payment_reports (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  lot_id uuid not null,
  person_id uuid not null,
  reported_by uuid not null references users (id),
  reported_by_name text not null,
  amount numeric(14, 2) not null check (amount > 0),
  paid_on date not null,
  method text not null check (method in ('transfer', 'cash', 'check', 'other')),
  reference text check (char_length(trim(reference)) between 1 and 120),
  note text check (char_length(trim(note)) between 1 and 500),
  file_name text check (char_length(file_name) between 1 and 200),
  content_type text not null check (content_type in ('application/pdf', 'image/jpeg')),
  content bytea not null check (octet_length(content) between 1 and 2000000),
  created_at timestamptz not null default now(),
  unique (id, community_id),
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (person_id, community_id) references persons (id, community_id)
);
create index payment_reports_lot_idx on payment_reports (community_id, lot_id, created_at desc);

create table payment_report_reviews (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  report_id uuid not null unique,
  decision text not null check (decision in ('accepted', 'rejected')),
  reason text check (char_length(trim(reason)) between 1 and 500),
  ledger_entry_id uuid unique references ledger_entries (id),
  reviewed_by uuid not null references users (id),
  reviewed_by_name text not null,
  reviewed_at timestamptz not null default now(),
  foreign key (report_id, community_id) references payment_reports (id, community_id),
  check ((decision = 'accepted') = (ledger_entry_id is not null)),
  check (decision = 'accepted' or reason is not null)
);

do $$
declare
  t text;
begin
  foreach t in array array['payment_reports', 'payment_report_reviews'] loop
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
