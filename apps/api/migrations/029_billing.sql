-- Facturación de SurPass: lo que Sistemas Informáticos del Sur le cobra a cada barrio. Son datos
-- de la plataforma, no del barrio: no llevan aislamiento por barrio y solo los maneja la
-- plataforma (`platform.manage`), sin barrio en contexto.
--
-- Un abono mensual por UF activa (con alguien vigente en el padrón) según el plan, más la puesta
-- en marcha en la primera factura. Las facturas guardan el precio con que se hicieron: cambiar un
-- plan no toca lo ya facturado. Una factura no se edita: se paga o se anula con motivo, una vez.

create table billing_plans (
  code text primary key check (code ~ '^[a-z]+$'),
  name text not null,
  position int not null,
  price_per_unit numeric(12, 2) not null default 0 check (price_per_unit >= 0),
  setup_fee numeric(12, 2) not null default 0 check (setup_fee >= 0),
  updated_by uuid references users (id),
  updated_at timestamptz not null default now()
);
insert into billing_plans (code, name, position) values
  ('accesos', 'Accesos', 1),
  ('guardia', 'Accesos y guardia', 2),
  ('completo', 'Completo', 3);

create table billing_subscriptions (
  community_id uuid primary key references communities (id),
  plan_code text not null references billing_plans (code),
  bill_to text not null check (bill_to in ('community', 'organization')),
  starts_on date not null,
  ends_on date check (ends_on is null or ends_on >= starts_on),
  updated_by uuid not null references users (id),
  updated_at timestamptz not null default now()
);

create table billing_invoices (
  id uuid primary key default gen_random_uuid(),
  period date not null check (extract(day from period) = 1),
  community_id uuid not null references communities (id),
  organization_id uuid references organizations (id),
  bill_to text not null check (bill_to in ('community', 'organization')),
  customer_name text not null,
  community_name text not null,
  plan_code text not null references billing_plans (code),
  plan_name text not null,
  units int not null check (units >= 0),
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  setup_fee numeric(12, 2) not null check (setup_fee >= 0),
  total numeric(14, 2) not null check (total = units * unit_price + setup_fee),
  issued_by uuid not null references users (id),
  created_at timestamptz not null default now()
);
create index billing_invoices_period_idx on billing_invoices (period, community_id);

create table billing_payments (
  invoice_id uuid primary key references billing_invoices (id),
  paid_on date not null,
  reference text check (reference is null or char_length(trim(reference)) between 1 and 120),
  recorded_by uuid not null references users (id),
  created_at timestamptz not null default now()
);

create table billing_voids (
  invoice_id uuid primary key references billing_invoices (id),
  reason text not null check (char_length(trim(reason)) between 1 and 500),
  voided_by uuid not null references users (id),
  created_at timestamptz not null default now()
);

grant select, update on billing_plans to surpass_app;
grant select, insert, update on billing_subscriptions to surpass_app;
grant select, insert on billing_invoices, billing_payments, billing_voids to surpass_app;

do $$
declare
  t text;
begin
  foreach t in array array['billing_invoices', 'billing_payments', 'billing_voids'] loop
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
