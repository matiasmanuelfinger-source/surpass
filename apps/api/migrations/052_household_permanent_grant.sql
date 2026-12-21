-- El propietario habilita a un familiar de su grupo a crear autorizaciones permanentes.
--
-- Vale solo para un conviviente. La API además mira que el grupo sea de un propietario: el
-- inquilino no crea permanentes, así que tampoco las habilita. Al quitar el permiso, las
-- permanentes que el familiar ya creó siguen hasta que alguien las anule.

alter table lot_links add column may_authorize_permanent boolean not null default false;
alter table lot_links add constraint lot_links_permanent_grant_check
  check (not may_authorize_permanent or kind = 'cohabitant');
