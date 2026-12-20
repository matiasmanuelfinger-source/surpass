-- Unir dos personas duplicadas del padrón. La duplicada no se borra porque su historia (movimientos,
-- consultas, invitaciones, bloqueos, seguros, votos) es de solo agregado y apunta a ella: queda
-- con `merged_into` señalando a la que queda, deja de figurar en el padrón y en el puesto, y las
-- reglas que miran a una persona la cuentan como la misma.
alter table persons
  add column merged_into uuid,
  add constraint persons_merged_into_fkey foreign key (merged_into, community_id) references persons (id, community_id),
  add constraint persons_merged_into_check check (merged_into <> id);

create index persons_merged_into_idx on persons (merged_into) where merged_into is not null;
