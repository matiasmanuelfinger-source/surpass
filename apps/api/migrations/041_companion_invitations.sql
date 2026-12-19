-- Acompañantes que llegan sin invitación propia: la guardia de turno le genera a cada uno una
-- invitación de un día que apunta a la invitación con la que vino (`companion_of`).
alter table authorizations drop constraint authorizations_channel_check;
alter table authorizations
  add constraint authorizations_channel_check check (channel in ('portal', 'guard_phone', 'guard_companion')),
  add column companion_of uuid,
  add constraint authorizations_companion_of_fkey
    foreign key (companion_of, community_id) references authorizations (id, community_id),
  add constraint authorizations_companion_channel_check
    check ((channel = 'guard_companion') = (companion_of is not null));
create index authorizations_companion_of_idx on authorizations (companion_of) where companion_of is not null;
