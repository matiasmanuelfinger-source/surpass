-- Consulta al lote por el portal: la guardia envía el pedido y un residente lo aprueba o lo
-- rechaza desde su teléfono.
--
-- El pedido es lo que espera respuesta. La respuesta se asienta en `consultations`, igual que
-- la de una llamada telefónica, así los rechazos y las autorizaciones se leen de un solo lugar.
-- Un pedido admite una sola respuesta: vale la primera.

create table consultation_requests (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  lot_id uuid not null,
  -- Si la visita ya figura en el padrón (por ejemplo, con un vínculo vencido).
  person_id uuid,
  visitor_name text not null check (length(trim(visitor_name)) > 0),
  visitor_document text check (visitor_document ~ '^[0-9A-Z]{5,15}$'),
  category text not null check (category in ('visit', 'delivery', 'service')),
  plate text check (plate ~ '^[A-Z0-9]{5,8}$'),
  companions integer not null default 0 check (companions between 0 and 50),
  notes text,
  -- Foto tomada en el puesto, para que el residente vea quién espera.
  photo bytea check (octet_length(photo) between 1 and 400000),
  shift_id uuid not null,
  guard_post_id uuid not null,
  guard_user_id uuid not null references users (id),
  created_at timestamptz not null default now(),
  -- Desde cuándo la guardia deja de esperar y llama por teléfono.
  call_after timestamptz not null,
  -- Hasta cuándo se puede responder.
  expires_at timestamptz not null,
  -- La guardia lo retiró: la visita se fue o se resolvió por teléfono.
  cancelled_at timestamptz,
  foreign key (lot_id, community_id) references lots (id, community_id),
  foreign key (person_id, community_id) references persons (id, community_id),
  foreign key (shift_id, community_id) references shifts (id, community_id),
  foreign key (guard_post_id, community_id) references guard_posts (id, community_id),
  unique (id, community_id),
  constraint consultation_requests_times check (call_after >= created_at and expires_at >= call_after)
);
create index consultation_requests_lot_idx on consultation_requests (lot_id, created_at desc);
create index consultation_requests_created_idx on consultation_requests (community_id, created_at desc);

alter table consultation_requests enable row level security;
alter table consultation_requests force row level security;
create policy community_isolation on consultation_requests
  using (community_id = app_current_community())
  with check (community_id = app_current_community());

-- Un pedido se crea y, a lo sumo, se cancela. Nada más cambia y nunca se borra.
grant select, insert on consultation_requests to surpass_app;
grant update (cancelled_at) on consultation_requests to surpass_app;

alter table consultations drop constraint consultations_channel_check;
alter table consultations add constraint consultations_channel_check check (channel in ('phone', 'portal'));
alter table consultations add column request_id uuid;
alter table consultations
  add foreign key (request_id, community_id) references consultation_requests (id, community_id);
alter table consultations
  add constraint consultations_portal_request check ((channel = 'portal') = (request_id is not null));
create unique index consultations_one_answer_per_request on consultations (request_id)
  where request_id is not null;
