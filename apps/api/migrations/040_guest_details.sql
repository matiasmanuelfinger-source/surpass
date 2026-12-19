-- Datos que completa el invitado en su página antes de recibir el código: los mismos que la
-- guardia tendría que pedirle en la entrada. El nombre completo y el documento ya existían.
alter table authorizations
  add column guest_birth_date date check (guest_birth_date between date '1900-01-01' and date '2100-01-01'),
  add column guest_phone text check (guest_phone ~ '^\+?[0-9 ()-]{6,30}$'),
  -- foot: llega a pie. vehicle: llega en vehículo, con patente y marca, modelo y color.
  add column guest_arrival text check (guest_arrival in ('foot', 'vehicle')),
  add column vehicle text check (char_length(vehicle) between 1 and 80);
