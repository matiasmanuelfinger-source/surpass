-- Dar de baja accesos y puestos de guardia.
--
-- Un acceso o un puesto no se borra: los turnos, los movimientos y el libro apuntan a ellos.
-- Se da de baja, deja de ofrecerse a la guardia y se puede reactivar.

alter table gates add column retired_at timestamptz;
alter table guard_posts add column retired_at timestamptz;
