-- Evento en un espacio común: se arma sobre una reserva de la misma UF (el SUM, por ejemplo).
--
-- La API mira que la reserva sea de la UF, no esté cancelada y abarque el horario del evento.
-- Una reserva tiene a lo sumo un evento en pie: cancelado ese, se puede armar otro.

alter table events add column booking_id uuid;
alter table events add constraint events_booking_fkey
  foreign key (booking_id, community_id) references amenity_bookings (id, community_id);
create unique index events_booking_key on events (booking_id) where booking_id is not null and cancelled_at is null;
