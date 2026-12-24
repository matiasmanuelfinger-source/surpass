-- Devoluciones parciales de Mercado Pago: el pago sigue aprobado y Mercado Pago informa cuánto
-- devolvió. Lo devuelto vuelve a sumar a la deuda de la UF con un movimiento `refund` que apunta
-- al pago (`refund_of`). Puede haber varias; entre todas no pasan el pago. Como todo en la cuenta,
-- de solo agregado.
alter table ledger_entries add column refund_of uuid;
alter table ledger_entries add constraint ledger_entries_refund_fkey
  foreign key (refund_of, community_id) references ledger_entries (id, community_id);
alter table ledger_entries drop constraint ledger_entries_kind_check;
alter table ledger_entries add constraint ledger_entries_kind_check
  check (kind in ('fee', 'fine', 'payment', 'reversal', 'interest', 'transfer', 'booking', 'refund'));
alter table ledger_entries add constraint ledger_entries_refund_check
  check ((kind = 'refund') = (refund_of is not null) and (kind <> 'refund' or amount > 0));
create index ledger_entries_refund_idx on ledger_entries (refund_of) where refund_of is not null;
