-- Votaciones ponderadas por coeficiente y con quórum, y acta.
--
-- Una votación por UF puede contar cada voto por el coeficiente de expensas de su UF
-- (weighting = 'share') y pedir un quórum: qué parte de las UF habilitadas (o del coeficiente)
-- tiene que votar para que el resultado valga. Las UF habilitadas y su coeficiente se fijan al
-- publicar, así el acta no cambia si después cambia el padrón.
--
-- La boleta de una votación por coeficiente guarda el coeficiente de la UF al votar, sin la UF.

alter table polls add column weighting text not null default 'unit' check (weighting in ('unit', 'share'));
alter table polls add column quorum_percent numeric(5, 2)
  check (quorum_percent is null or (quorum_percent > 0 and quorum_percent <= 100));
alter table polls add column eligible_units integer check (eligible_units is null or eligible_units >= 0);
alter table polls add column eligible_share numeric(12, 6) check (eligible_share is null or eligible_share >= 0);
alter table polls add constraint polls_share_is_per_unit check (weighting = 'unit' or kind = 'per_unit');
alter table polls add constraint polls_quorum_is_per_unit check (quorum_percent is null or kind = 'per_unit');
alter table polls add constraint polls_share_has_base check (weighting = 'unit' or eligible_share > 0);

alter table poll_ballots add column weight numeric(9, 6) check (weight is null or weight > 0);
