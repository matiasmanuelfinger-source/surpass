-- Expensas con coeficiente por UF e interés por mora.
--
-- Cada UF puede tener su coeficiente (porcentaje de participación en los gastos). Al liquidar un
-- mes, la administración puede mandar el total a repartir en vez del monto de cada UF: la API lo
-- reparte según los coeficientes. Sin coeficiente, la UF no entra en el reparto.
--
-- Al liquidar, también puede pedir un interés por mora: cada UF con deuda vencida suma un
-- movimiento 'interest' por ese porcentaje de lo vencido, atado al mes que se liquida (uno por UF).

alter table lots add column fee_share numeric(9, 6) check (fee_share is null or (fee_share >= 0 and fee_share <= 100));
grant update (fee_share) on lots to surpass_app;

alter table ledger_entries drop constraint ledger_entries_kind_check;
alter table ledger_entries add constraint ledger_entries_kind_check
  check (kind in ('fee', 'fine', 'payment', 'reversal', 'interest'));
-- La expensa y el interés de un mes van atados a ese mes; nada más lleva mes.
alter table ledger_entries drop constraint ledger_entries_check1;
alter table ledger_entries add constraint ledger_entries_period_check
  check ((kind in ('fee', 'interest')) = (period_id is not null));
-- Una expensa y un interés por UF y por mes.
alter table ledger_entries drop constraint ledger_entries_period_id_lot_id_key;
alter table ledger_entries add constraint ledger_entries_period_lot_kind_key unique (period_id, lot_id, kind);
