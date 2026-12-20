-- Límite de pedidos de la página del invitado.
--
-- La página es pública: alcanza con el enlace. Para que un enlace no sirva para martillar la API,
-- cada uno tiene una cuenta de pedidos por minuto, aparte para mirar ('view') y para guardar
-- ('save'). La cuenta arranca con el primer pedido y vale un minuto; después vuelve a uno. Un enlace falso no llega acá: la firma se revisa antes, sin tocar la base.
--
-- Es una tabla de plataforma, como login_attempts: no guarda datos del barrio ni del invitado,
-- solo el identificador de la credencial (que sin la firma no abre nada) y cuántos pedidos hubo.

create table public_link_hits (
  credential_id uuid not null,
  kind text not null check (kind in ('view', 'save')),
  window_start timestamptz not null,
  hits integer not null check (hits > 0),
  primary key (credential_id, kind)
);
create index public_link_hits_window_idx on public_link_hits (window_start);

grant select, insert, update, delete on public_link_hits to surpass_app;
