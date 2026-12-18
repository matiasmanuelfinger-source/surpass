-- Grupo familiar de la UF.
--
-- El titular (propietario o inquilino) suma desde el portal a su familia y al personal de la casa.
-- Cada uno queda con un vínculo que apunta al del titular (`household_link_id`), así:
--   * el grupo del inquilino rige mientras rija el contrato del inquilino, sin copiar fechas;
--   * mientras la UF está alquilada, el propietario y su grupo dejan de figurar como residentes,
--     y vuelven solos cuando vence el contrato.
-- Quien cargó la administración sin grupo sigue rigiendo por sus propias fechas.

alter table lot_links add constraint lot_links_id_community_key unique (id, community_id);
alter table lot_links add column household_link_id uuid;
alter table lot_links add constraint lot_links_household_fkey
  foreign key (household_link_id, community_id) references lot_links (id, community_id) on delete cascade;
create index lot_links_household_idx on lot_links (household_link_id);

-- El grupo es de un propietario o un inquilino de la misma UF, y en él entran solo convivientes
-- y personal de la casa.
create function lot_links_check_household() returns trigger language plpgsql as $$
declare
  head lot_links;
begin
  if new.household_link_id is null then
    return new;
  end if;
  select * into head from lot_links where id = new.household_link_id;
  if head.lot_id is distinct from new.lot_id or head.kind not in ('owner', 'tenant')
     or head.household_link_id is not null or new.kind not in ('cohabitant', 'employee') then
    raise exception 'El grupo familiar es de un propietario o un inquilino de la misma UF, y suma convivientes o personal de la casa'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger lot_links_check_household before insert or update of household_link_id, lot_id, kind on lot_links
  for each row execute function lot_links_check_household();

-- Fechas propias del vínculo, contadas en hora de Argentina.
create function lot_link_dates_current(valid_from date, valid_until date) returns boolean
  language sql stable as $$
  select (valid_from is null or valid_from <= today) and (valid_until is null or valid_until >= today)
    from (select (now() at time zone 'America/Argentina/Buenos_Aires')::date as today) d
$$;

-- El vínculo rige hoy: sus fechas, las de su titular si es de un grupo, y que la UF no esté
-- alquilada si es del lado del propietario.
create function lot_link_current(k lot_links) returns boolean
  language sql stable as $$
  select lot_link_dates_current(k.valid_from, k.valid_until)
     and (k.household_link_id is null or exists (
           select 1 from lot_links h
            where h.id = k.household_link_id and lot_link_dates_current(h.valid_from, h.valid_until)))
     and not (
           (k.kind = 'owner' or exists (
              select 1 from lot_links h where h.id = k.household_link_id and h.kind = 'owner'))
           and exists (
              select 1 from lot_links t
               where t.lot_id = k.lot_id and t.kind = 'tenant' and t.household_link_id is null
                 and lot_link_dates_current(t.valid_from, t.valid_until)))
$$;
