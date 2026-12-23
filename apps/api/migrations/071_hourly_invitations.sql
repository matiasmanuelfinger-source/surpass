-- Delivery y servicio anunciados por horas: una invitación de un día puede llevar la franja en
-- que llega (time_from, time_until; vale media hora antes y después) y una permanencia máxima
-- propia (stay_minutes), que manda sobre la del barrio al entrar.
alter table authorizations add column stay_minutes integer check (stay_minutes between 5 and 720);

alter table authorizations drop constraint authorizations_shape;
alter table authorizations add constraint authorizations_shape check (
  (kind = 'single' and valid_until is not null and valid_until = valid_from
     and max_uses is not null and max_uses = 1 and weekdays is null
     and ((time_from is null and time_until is null)
          or (time_from is not null and time_until is not null and time_from <> time_until
              and category in ('delivery', 'service'))))
  or (kind = 'range' and valid_until is not null and valid_until >= valid_from and max_uses is null
     and weekdays is null and time_from is null and time_until is null)
  or (kind = 'permanent' and (valid_until is null or valid_until >= valid_from) and max_uses is null
     and weekdays is not null and cardinality(weekdays) between 1 and 7 and weekdays <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]
     and time_from is not null and time_until is not null)
);
alter table authorizations add constraint authorizations_stay_is_hourly
  check (stay_minutes is null or (kind = 'single' and category in ('delivery', 'service')));
