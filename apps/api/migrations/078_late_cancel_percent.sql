-- Cancelar tarde con porcentaje: un espacio con plazo para cancelar sin cargo puede cobrar solo una
-- parte del precio a quien cancela tarde (de 1 a 100 %; nulo es el precio entero, como hasta ahora).
-- La reserva lo copia, como el precio y el plazo. El resto vuelve a la cuenta de la UF con una
-- anulación por esa parte.
alter table amenities add column late_cancel_percent int check (late_cancel_percent between 1 and 100);
alter table amenities add constraint amenities_late_cancel_percent_needs_term
  check (late_cancel_percent is null or free_cancel_hours is not null);
alter table amenity_bookings add column late_cancel_percent int check (late_cancel_percent between 1 and 100);
