-- Ley 25.326: la foto para el facial es un dato biométrico y se guarda solo con consentimiento
-- expreso. Cada foto que se carga deja una constancia: quién la dio (el vecino desde el portal, o
-- la administración que declara que la persona firmó el suyo) y la versión de la política de
-- privacidad que regía. La constancia queda aunque la foto se borre, y no se cambia ni se borra.

create table face_consents (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references communities (id),
  person_id uuid not null,
  own boolean not null,
  given_by uuid not null references users (id),
  given_by_name text not null,
  policy_version text not null check (length(policy_version) between 1 and 40),
  given_at timestamptz not null default now(),
  foreign key (person_id, community_id) references persons (id, community_id)
);
create index face_consents_person_idx on face_consents (person_id, given_at);

alter table face_consents enable row level security;
alter table face_consents force row level security;
create policy community_isolation on face_consents
  using (community_id = app_current_community()) with check (community_id = app_current_community());

create trigger face_consents_no_change before update or delete on face_consents
  for each row execute function forbid_change();
create trigger face_consents_no_truncate before truncate on face_consents
  for each statement execute function forbid_change();

grant select, insert on face_consents to surpass_app;
