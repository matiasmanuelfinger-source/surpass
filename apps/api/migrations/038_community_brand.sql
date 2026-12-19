-- Marca del barrio: color del panel, color de acento, logo y dirección de su pantalla de ingreso.
--
-- Sin nada cargado, el barrio usa la marca de SurPass. La dirección de ingreso (`/ingresar/<dirección>`)
-- es única entre todos los barrios. El color principal va de fondo con texto claro encima: la API
-- se asegura de que se lea (contraste) antes de guardarlo.
alter table communities
  add column login_slug text check (login_slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  add column brand_color text check (brand_color ~ '^#[0-9a-f]{6}$'),
  add column accent_color text check (accent_color ~ '^#[0-9a-f]{6}$'),
  -- Cambia cada vez que se carga un logo (milisegundos de la carga): va en la dirección de la
  -- imagen para que el navegador no muestre el anterior. Null sin logo.
  add column logo_version bigint,
  add constraint communities_accent_needs_color check (accent_color is null or brand_color is not null);
create unique index communities_login_slug_key on communities (login_slug);

-- El logo: un PNG de hasta 300 KB, uno por barrio. Cambiarlo lo reemplaza.
create table community_logos (
  community_id uuid primary key references communities (id) on delete cascade,
  content bytea not null check (octet_length(content) between 1 and 300000),
  width int not null check (width between 64 and 2000),
  height int not null check (height between 64 and 2000),
  uploaded_by uuid not null references users (id),
  uploaded_by_name text not null,
  uploaded_at timestamptz not null default clock_timestamp()
);
alter table community_logos enable row level security;
alter table community_logos force row level security;
create policy community_isolation on community_logos
  using (community_id = app_current_community()) with check (community_id = app_current_community());
grant select, insert, update, delete on community_logos to surpass_app;
