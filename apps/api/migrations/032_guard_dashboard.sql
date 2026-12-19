-- Tablero del puesto.
--
-- La visita puede llegar a pie o en vehículo: en vehículo se anota la patente y, aparte, cómo es
-- (marca, modelo y color), para reconocerlo en el carril. A pie no lleva ninguna de las dos.
--
-- Cuando un vecino avisa por teléfono que viene alguien, la guardia carga la invitación de un día a
-- nombre de quien avisó: `channel` dice que la cargó el puesto y no el vecino desde el portal.
--
-- Un proveedor que llega sin invitación también se consulta a la UF por el portal.

alter table movements
  add column vehicle text check (vehicle is null or length(trim(vehicle)) between 1 and 80);

alter table authorizations
  add column channel text not null default 'portal' check (channel in ('portal', 'guard_phone'));

alter table consultation_requests drop constraint consultation_requests_category_check;
alter table consultation_requests
  add constraint consultation_requests_category_check check (category in ('visit', 'delivery', 'service', 'provider'));
