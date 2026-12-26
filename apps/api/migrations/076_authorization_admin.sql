-- Invitaciones del barrio: la administración y el jefe de seguridad anulan una invitación con motivo
-- y le ponen una hora propia de toque de queda, que manda sobre la de la persona, la UF y el tipo.
alter table authorizations add column revoke_reason text check (char_length(trim(revoke_reason)) between 1 and 300);
alter table authorizations
  add column curfew_time time check (curfew_time >= time '12:00' or curfew_time <= time '05:00');
create index authorizations_community_created_idx on authorizations (community_id, created_at desc);
