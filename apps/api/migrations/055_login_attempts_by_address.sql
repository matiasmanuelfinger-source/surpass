-- Límite de intentos de ingreso también por dirección de red.
--
-- En el servidor con HTTPS, el proxy de adelante informa la dirección de quien intenta ingresar.
-- Con ella, el freno de un correo vale para la dirección que insistió (así quien conoce un correo
-- ya no le frena el ingreso a su dueño) y una dirección que junta muchos intentos fallidos queda
-- frenada para cualquier correo. Sin proxy (la PC de pruebas) la columna queda vacía y rige el
-- freno por correo de siempre.
--
-- Como con el correo, no se guarda la dirección: se guarda una huella con clave.

alter table login_attempts add column address_hash text;
create index login_attempts_address_idx on login_attempts (address_hash, at) where address_hash is not null;
create index login_attempts_email_address_idx on login_attempts (email_hash, address_hash, at);
