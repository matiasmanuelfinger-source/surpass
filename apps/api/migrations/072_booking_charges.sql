-- Reservas con cargo: un espacio puede tener un precio por reserva. La reserva copia el precio del
-- momento y, cuando queda confirmada, el cargo pasa a la cuenta de la UF (`kind = 'booking'`,
-- uno por reserva). Si se cancela o se rechaza después, se anula con un `reversal` que apunta a él.
alter table amenities add column price numeric(12, 2) check (price is null or price > 0);
alter table amenity_bookings add column price numeric(12, 2) check (price is null or price > 0);

alter table ledger_entries add column booking_id uuid unique;
alter table ledger_entries add constraint ledger_entries_booking_fkey
  foreign key (booking_id, community_id) references amenity_bookings (id, community_id);
alter table ledger_entries drop constraint ledger_entries_kind_check;
alter table ledger_entries add constraint ledger_entries_kind_check
  check (kind in ('fee', 'fine', 'payment', 'reversal', 'interest', 'transfer', 'booking'));
alter table ledger_entries add constraint ledger_entries_booking_check check ((kind = 'booking') = (booking_id is not null));
