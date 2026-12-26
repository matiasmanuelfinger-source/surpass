-- Relés de barrera: las barreras no tienen red, tienen una entrada de pulsador. Un relé Shelly con
-- red (Pro 1, Pro 2 o Pro 3) se cablea a ese pulsador, un canal por barrera. El relé no lee ni
-- mira un sentido: abre. Cada cámara, facial o lector puede decir qué canal de qué relé abre su
-- barrera; sin relé, la orden va al propio equipo, como hasta ahora.
alter table devices drop constraint devices_brand_check;
alter table devices add constraint devices_brand_check check (brand in ('zkteco', 'dahua', 'hikvision', 'shelly'));
alter table devices drop constraint devices_kind_check;
alter table devices add constraint devices_kind_check
  check (kind in ('plate_camera', 'face_terminal', 'tag_reader', 'barrier_relay'));
alter table devices add constraint devices_relay_is_shelly check ((brand = 'shelly') = (kind = 'barrier_relay'));

alter table devices alter column direction drop not null;
alter table devices add column channel_names text[];
alter table devices add constraint devices_relay_shape check (
  case when kind = 'barrier_relay'
    then direction is null and channel_names is not null and cardinality(channel_names) between 1 and 3
         and array_position(channel_names, null) is null
    else direction is not null and channel_names is null
  end
);

-- Qué canal de qué relé abre la barrera de este equipo.
alter table devices add column relay_device_id uuid;
alter table devices add column relay_channel smallint check (relay_channel between 1 and 3);
alter table devices add constraint devices_relay_fk
  foreign key (relay_device_id, community_id) references devices (id, community_id);
alter table devices add constraint devices_relay_pair check ((relay_device_id is null) = (relay_channel is null));
alter table devices add constraint devices_relay_not_self check (relay_device_id is distinct from id);
create index devices_relay_idx on devices (relay_device_id) where relay_device_id is not null;

-- La orden de abrir lleva el canal cuando va a un relé, y de qué equipo salió.
alter table device_commands add column channel smallint check (channel between 1 and 3);
alter table device_commands add column from_device_id uuid;
alter table device_commands add constraint device_commands_from_fk
  foreign key (from_device_id, community_id) references devices (id, community_id);
