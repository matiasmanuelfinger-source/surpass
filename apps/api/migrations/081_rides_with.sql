-- Los que entran juntos en un vehículo: el ingreso de cada acompañante apunta al del que maneja
-- (el primero del grupo, que lleva la patente). Así, buscando la patente en el puesto aparecen
-- todos los que llegaron en ese vehículo y pueden salir juntos.
alter table movements add column rides_with uuid;
alter table movements add constraint movements_rides_with_fkey
  foreign key (rides_with, community_id) references movements (id, community_id);
alter table movements add constraint movements_rides_with_entry check (direction = 'entry' or rides_with is null);
create index movements_rides_with_idx on movements (rides_with) where rides_with is not null;
