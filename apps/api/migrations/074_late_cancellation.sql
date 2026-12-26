-- Cancelar tarde: un espacio con precio puede fijar hasta cuántas horas antes se cancela sin cargo.
-- La reserva copia el plazo del momento, como el precio. Si quien reservó la cancela dentro del
-- plazo, el cargo queda en la cuenta de la UF; si la cancela la administración, se anula igual.
alter table amenities add column free_cancel_hours int check (free_cancel_hours between 1 and 168);
alter table amenities add constraint amenities_free_cancel_needs_price check (free_cancel_hours is null or price is not null);
alter table amenity_bookings add column free_cancel_hours int check (free_cancel_hours between 1 and 168);
