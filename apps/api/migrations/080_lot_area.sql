-- Superficie de cada UF en m², que se carga en el padrón. Una votación por UF puede contar cada voto
-- por la superficie (weighting = 'area'), como por coeficiente: lo habilitado queda fijo al
-- publicar en eligible_share y la boleta guarda los m² en weight.
alter table lots add column area_m2 numeric(10, 2) check (area_m2 is null or (area_m2 > 0 and area_m2 <= 1000000));
alter table polls drop constraint polls_weighting_check;
alter table polls add constraint polls_weighting_check check (weighting in ('unit', 'share', 'both', 'area'));
-- Los m² no entran en las columnas pensadas para porcentajes: se agrandan.
alter table poll_ballots alter column weight type numeric(16, 6);
alter table polls alter column eligible_share type numeric(18, 6);
