-- Retirar un seguro o ART cargado por error. El archivo no se borra: queda guardado y figura
-- retirado, con motivo, para quien lo cargó; deja de contar para el vencimiento y los avisos, y la
-- guardia ya no lo ve. Se retira una sola vez. De solo agregado, como el resto.
alter table insurance_documents add constraint insurance_documents_id_community_key unique (id, community_id);

create table insurance_document_withdrawals (
  document_id uuid primary key,
  community_id uuid not null references communities (id),
  reason text not null check (char_length(trim(reason)) between 1 and 300),
  withdrawn_by uuid not null references users (id),
  withdrawn_by_name text not null check (char_length(trim(withdrawn_by_name)) > 0),
  withdrawn_at timestamptz not null default now(),
  foreign key (document_id, community_id) references insurance_documents (id, community_id)
);

alter table insurance_document_withdrawals enable row level security;
alter table insurance_document_withdrawals force row level security;
create policy community_isolation on insurance_document_withdrawals
  using (community_id = app_current_community()) with check (community_id = app_current_community());
grant select, insert on insurance_document_withdrawals to surpass_app;
create trigger insurance_document_withdrawals_no_change before update or delete on insurance_document_withdrawals
  for each row execute function forbid_change();
create trigger insurance_document_withdrawals_no_truncate before truncate on insurance_document_withdrawals
  for each statement execute function forbid_change();
