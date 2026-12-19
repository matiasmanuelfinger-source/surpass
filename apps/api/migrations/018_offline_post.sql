-- Puesto sin internet: lo que la guardia registra sin conexión se sube después, con la hora en que
-- pasó. Cada registro trae un identificador que arma la computadora del puesto, así subirlo dos
-- veces no lo duplica.
--
-- La API verifica cada ingreso al recibirlo. Lo que no puede verificar no se pierde: se registra
-- con `basis = 'offline'` y queda marcado para que lo revise el supervisor.

alter table movements add column offline_client_id uuid;
create unique index movements_offline_client on movements (community_id, offline_client_id)
  where offline_client_id is not null;

alter table movements drop constraint movements_basis_check;
alter table movements add constraint movements_basis_check
  check (basis in ('registry', 'consultation', 'override', 'authorization', 'work', 'event', 'offline'));

alter table movements drop constraint movements_review_flags_check;
alter table movements add constraint movements_review_flags_check
  check (review_flags <@ array['document_mismatch', 'plate_mismatch', 'offline_unverified', 'offline_blocked']);
