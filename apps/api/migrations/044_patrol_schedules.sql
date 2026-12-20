-- Rondas programadas: cada recorrido puede tener días (1 lunes … 7 domingo) y horarios de salida,
-- en hora de Argentina. Sin horarios, el recorrido se hace cuando se quiere, como hasta ahora.
-- Si una ronda se hizo o no, no se guarda: sale de las rondas que empezaron cerca de cada horario
-- (`slotsOfDay` en src/patrols/patrol-schedule.ts).

alter table patrol_routes
  add column weekdays smallint[] not null default '{1,2,3,4,5,6,7}'
    check (cardinality(weekdays) between 0 and 7 and weekdays <@ '{1,2,3,4,5,6,7}'::smallint[]),
  add column times time[] not null default '{}' check (cardinality(times) <= 24);

grant update (weekdays, times) on patrol_routes to surpass_app;
