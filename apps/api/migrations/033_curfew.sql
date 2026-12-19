-- Toque de queda.
--
-- Cada barrio fija desde qué hora no puede seguir adentro cada tipo de visita (en
-- `communities.settings`, como las demás reglas de acceso), y la administración puede fijarle una
-- hora propia a una persona del padrón, por ejemplo a la empleada de una UF. El toque de queda
-- empieza entre las 12:00 y las 05:00 y corre hasta las 6 de la mañana, en hora de Argentina.
--
-- La hora queda fija en el ingreso (`curfew_at`), como la permanencia máxima: cambiar la regla
-- después no cambia lo que ya entró.

alter table persons
  add column curfew_time time check (curfew_time >= time '12:00' or curfew_time <= time '05:00');

alter table movements add column curfew_at timestamptz;
alter table movements add constraint movements_curfew_entry check (direction = 'entry' or curfew_at is null);

-- Cuándo empieza el toque de queda de quien entró en `entered`. El día del puesto va de 6 a 6: lo
-- que entra de madrugada cuenta para la noche anterior. Una hora desde las 12:00 es de ese día; una
-- hasta las 05:00, de la madrugada siguiente. Si ya empezó, la hora queda en el pasado.
create function curfew_start(entered timestamptz, start_at time) returns timestamptz
language sql stable as $$
  select ((local.at::date - case when local.at::time < time '06:00' then 1 else 0 end
           + case when start_at >= time '12:00' then 0 else 1 end)
          + start_at) at time zone 'America/Argentina/Buenos_Aires'
    from (select entered at time zone 'America/Argentina/Buenos_Aires' as at) local
$$;
