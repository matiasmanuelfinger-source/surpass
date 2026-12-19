-- Dar de baja una UF entera.
--
-- Una UF no se borra: los movimientos, la cuenta de expensas, las actas y la auditoría apuntan a
-- ella. Se da de baja con fecha y motivo, deja de ofrecerse y no admite nada nuevo, y se reactiva.

alter table lots
  add column retired_at timestamptz,
  add column retired_reason text,
  add constraint lots_retired_with_reason check (
    (retired_at is null and retired_reason is null)
    or (retired_at is not null and length(trim(retired_reason)) > 0)
  );
