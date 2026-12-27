-- Cuándo entró por última vez el agente del barrio con la clave de cada equipo. Se anota a lo
-- sumo una vez cada 30 segundos (el agente pregunta por las órdenes cada segundo). Si pasan más de
-- 2 minutos sin noticias, el equipo figura sin conexión en Equipos y en el puesto.
alter table devices add column agent_seen_at timestamptz;
