-- Mayorías especiales en las votaciones por UF: para ganar, una opción puede necesitar más de la
-- mitad, dos tercios o todos, contados sobre los votos emitidos o sobre todo lo habilitado al
-- publicar. Sin mayoría especial (plurality) gana la más votada, como hasta ahora.
alter table polls add column majority text not null default 'plurality'
  check (majority in ('plurality', 'absolute', 'two_thirds', 'unanimous'));
alter table polls add column majority_base text not null default 'votes'
  check (majority_base in ('votes', 'eligible'));
alter table polls add constraint polls_majority_is_per_unit
  check ((majority = 'plurality' and majority_base = 'votes') or kind = 'per_unit');
