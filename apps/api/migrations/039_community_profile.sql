-- Datos del barrio que la administración cambia en Ajustes del barrio: la dirección y el teléfono
-- de la guardia. El invitado los ve en su página, para llegar y para llamar si algo falla.
alter table communities
  add column address text check (char_length(address) between 1 and 200),
  add column guard_phone text check (guard_phone ~ '^\+?[0-9 ()-]{6,30}$');
