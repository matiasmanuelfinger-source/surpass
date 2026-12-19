-- Cobro de expensas en línea. Cada barrio cobra con su propia cuenta de Mercado Pago: la
-- administración carga el access token y la clave secreta de los avisos, que se guardan cifrados
-- (AES-256-GCM, clave derivada de JWT_SECRET). Para probar sin cuenta, una instalación con
-- PAYMENTS_SIMULATOR=1 ofrece el cobro simulado.
--
-- Cuando un vecino paga, queda una intención de pago con el monto. Cada pago aprobado de Mercado
-- Pago entra a la cuenta de la UF (un movimiento 'payment' con método 'mercadopago') una sola vez.
-- Si el vecino paga dos veces el mismo enlace, entran los dos: la plata recibida siempre figura.

create table online_payment_settings (
  community_id uuid primary key references communities (id),
  provider text not null check (provider in ('mercadopago', 'simulator')),
  access_token_enc bytea,
  webhook_secret_enc bytea,
  -- Los últimos caracteres del token, para reconocerlo sin mostrarlo.
  token_hint text,
  updated_by uuid not null references users (id),
  updated_at timestamptz not null default now(),
  check ((provider = 'mercadopago') = (access_token_enc is not null and webhook_secret_enc is not null))
);

create table payment_intents (
  id uuid primary key,
  community_id uuid not null references communities (id),
  lot_id uuid not null,
  amount numeric(12, 2) not null check (amount > 0),
  provider text not null check (provider in ('mercadopago', 'simulator')),
  created_by uuid not null references users (id),
  created_by_name text not null,
  created_at timestamptz not null default now(),
  foreign key (lot_id, community_id) references lots (id, community_id),
  unique (id, community_id)
);
create index payment_intents_creator_idx on payment_intents (community_id, created_by, created_at desc);

alter table ledger_entries drop constraint ledger_entries_method_check;
alter table ledger_entries
  add constraint ledger_entries_method_check
  check (method in ('transfer', 'cash', 'check', 'other', 'mercadopago'));
alter table ledger_entries add column intent_id uuid;
create index ledger_entries_intent_idx on ledger_entries (intent_id) where intent_id is not null;
alter table ledger_entries add column external_payment_id text unique
  check (external_payment_id is null or char_length(external_payment_id) between 1 and 64);
alter table ledger_entries
  add foreign key (intent_id, community_id) references payment_intents (id, community_id);
alter table ledger_entries
  add check (intent_id is null or (kind = 'payment' and method = 'mercadopago'));

do $$
declare
  t text;
begin
  foreach t in array array['online_payment_settings', 'payment_intents'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy community_isolation on %I using (community_id = app_current_community()) with check (community_id = app_current_community())',
      t
    );
  end loop;
end $$;

-- La configuración se cambia y se apaga; las intenciones de pago no se tocan.
grant select, insert, update, delete on online_payment_settings to surpass_app;
grant select, insert on payment_intents to surpass_app;
create trigger payment_intents_no_change before update or delete on payment_intents
  for each row execute function forbid_change();
create trigger payment_intents_no_truncate before truncate on payment_intents
  for each statement execute function forbid_change();
