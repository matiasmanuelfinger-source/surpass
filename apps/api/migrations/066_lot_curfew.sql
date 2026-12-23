-- Toque de queda propio de una UF: vale para quienes no son residentes y entran a esa UF. Manda
-- sobre el de su tipo de visita; la hora propia de una persona del padrón manda sobre esta.
alter table lots
  add column curfew_time time check (curfew_time >= time '12:00' or curfew_time <= time '05:00');
