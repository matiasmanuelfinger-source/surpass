-- Recuperar la contraseña de una cuenta ya activada.
--
-- El enlace para cambiarla es igual al de activación (un solo uso, se guarda solo su huella) y vive
-- en la misma tabla. `purpose` dice para qué sirve cada uno: un enlace de activación nunca cambia
-- una contraseña existente, y uno de cambio nunca activa una cuenta.

alter table account_activations
  add column purpose text not null default 'activation' check (purpose in ('activation', 'password_reset'));

-- Versión de las sesiones de la persona. Cada token lleva la versión con la que se emitió; al
-- cambiar la contraseña la versión sube y todos los tokens anteriores dejan de servir.
alter table users add column session_version integer not null default 0;
