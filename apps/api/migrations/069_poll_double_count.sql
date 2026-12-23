-- Doble exigencia en las votaciones por UF: se cuenta por UF y por coeficiente a la vez
-- (weighting = 'both'). Las otras reglas ya dicen «weighting = 'unit' o …», así valen igual.
alter table polls drop constraint polls_weighting_check;
alter table polls add constraint polls_weighting_check check (weighting in ('unit', 'share', 'both'));
