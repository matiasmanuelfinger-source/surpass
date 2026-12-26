-- Las fotos que saca el puesto se guardan los días que elige cada barrio (`movementPhotoDays` en
-- `communities.settings`, de 30 a 3650; lo que falta o está fuera de rango vale 3650). Pasado el
-- plazo, la API las borra. La foto sigue sin poder cambiarse, y la base no deja borrar una que
-- todavía está dentro del plazo de su barrio: el movimiento queda, sin su foto.

create function movement_photo_days(community uuid) returns int
  language sql stable
  as $$
  select coalesce((select case when jsonb_typeof(c.settings->'movementPhotoDays') = 'number'
                                and (c.settings->>'movementPhotoDays') ~ '^[0-9]{1,6}$'
                                and (c.settings->>'movementPhotoDays')::int between 30 and 3650
                               then (c.settings->>'movementPhotoDays')::int end
                     from communities c where c.id = community), 3650)
$$;

create function movement_photo_only_expired() returns trigger
  language plpgsql
  as $$
begin
  if old.created_at >= now() - make_interval(days => movement_photo_days(old.community_id)) then
    raise exception 'movement_photos: la foto está dentro del plazo del barrio y no se borra';
  end if;
  return old;
end $$;

drop trigger movement_photos_no_change on movement_photos;
create trigger movement_photos_no_change before update on movement_photos
  for each row execute function forbid_change();
create trigger movement_photos_only_expired before delete on movement_photos
  for each row execute function movement_photo_only_expired();

grant delete on movement_photos to surpass_app;

-- La barrida busca por barrio y fecha.
create index movement_photos_created_idx on movement_photos (community_id, created_at);
