-- Unir dos UF: la que se une queda dada de baja y apunta a la que queda; su historia no se toca.
-- El saldo de expensas pasa con un movimiento `transfer` en cada cuenta, que nombra a la otra UF.

alter table lots add column merged_into uuid;
alter table lots add constraint lots_merged_into_fkey
  foreign key (merged_into, community_id) references lots (id, community_id);
alter table lots add constraint lots_merged_into_check
  check (merged_into is null or (merged_into <> id and retired_at is not null));

alter table ledger_entries add column related_lot_id uuid;
alter table ledger_entries add constraint ledger_entries_related_lot_fkey
  foreign key (related_lot_id, community_id) references lots (id, community_id);

alter table ledger_entries drop constraint ledger_entries_kind_check;
alter table ledger_entries add constraint ledger_entries_kind_check
  check (kind in ('fee', 'fine', 'payment', 'reversal', 'interest', 'transfer'));
-- Lo que se debe suma y lo que se paga resta; una anulación o un pase de saldo pueden ir para los dos lados.
alter table ledger_entries drop constraint ledger_entries_check;
alter table ledger_entries add constraint ledger_entries_sign_check
  check (kind in ('reversal', 'transfer') or (kind = 'payment') = (amount < 0));
alter table ledger_entries add constraint ledger_entries_transfer_check
  check ((kind = 'transfer') = (related_lot_id is not null));
