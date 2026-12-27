/**
 * Prueba de carga: arma un barrio grande en una base aparte y mide cuánto tardan las pantallas que
 * más se usan. No toca ninguna otra base.
 *
 *   sudo -u postgres psql -c "create database surpass_carga owner surpass"
 *   pnpm ts-node scripts/prueba-de-carga.ts            (UF=500 DIAS=365 POR_DIA=300 por defecto)
 *
 * La base se vacía y se vuelve a sembrar en cada corrida. Imprime, por pantalla, la mediana y el
 * peor de 7 pedidos, y avisa cuál pasa de 1 segundo.
 */
import { Pool } from 'pg';
import { createApp } from '../src/app';
import { hashPassword } from '../src/auth/password';
import { runMigrations } from '../src/db/migrate';

const OWNER = process.env.CARGA_OWNER_URL ?? 'postgres://surpass:surpass@localhost:5432/surpass_carga';
const APP = process.env.CARGA_APP_URL ?? 'postgres://surpass_api:surpass_api@localhost:5432/surpass_carga';
const LOTS = Number(process.env.UF ?? 500);
const DAYS = Number(process.env.DIAS ?? 365);
const PER_DAY = Number(process.env.POR_DIA ?? 300);
const PASSWORD = 'Clave-de-carga-123';
const SLOW_MS = 1000;

async function seed(owner: Pool): Promise<{ communityId: string; adminEmail: string; guardEmail: string }> {
  const client = await owner.connect();
  try {
    await client.query('begin');
    const hash = await hashPassword(PASSWORD);
    const c = (
      await client.query<{ id: string }>(`insert into communities (name, kind) values ('Barrio de Carga', 'country') returning id`)
    ).rows[0].id;
    await client.query("select set_config('app.community_id', $1, true)", [c]);
    const admin = (
      await client.query<{ id: string; email: string }>(
        `insert into users (email, full_name, password_hash) values ('admin.carga@example.com', 'Admin Carga', $1) returning id, email`,
        [hash],
      )
    ).rows[0];
    const guard = (
      await client.query<{ id: string; email: string }>(
        `insert into users (email, full_name, password_hash) values ('guardia.carga@example.com', 'Guardia Carga', $1) returning id, email`,
        [hash],
      )
    ).rows[0];
    await client.query(
      `insert into role_assignments (user_id, role, scope, community_id)
       values ($1, 'community_admin', 'community', $3), ($2, 'guard', 'community', $3)`,
      [admin.id, guard.id, c],
    );
    const gate = (await client.query<{ id: string }>(`insert into gates (community_id, name) values ($1, 'Principal') returning id`, [c]))
      .rows[0].id;
    const post = (
      await client.query<{ id: string }>(`insert into guard_posts (community_id, gate_id, name) values ($1, $2, 'Puesto 1') returning id`, [
        c,
        gate,
      ])
    ).rows[0].id;

    // UF, cuatro personas por UF (propietario y tres convivientes) y un vehículo.
    await client.query(
      `insert into lots (community_id, code, fee_share)
       select $1, 'UF ' || n, round(100.0 / $2, 4) from generate_series(1, $2) n`,
      [c, LOTS],
    );
    await client.query(
      `insert into persons (community_id, full_name, document_number, phone)
       select $1, 'Vecino ' || l.n || '-' || k, (20000000 + l.n * 10 + k)::text, '11' || (40000000 + l.n * 10 + k)
         from generate_series(1, $2) l(n), generate_series(1, 4) k`,
      [c, LOTS],
    );
    await client.query(
      `insert into lot_links (community_id, lot_id, person_id, kind)
       select $1, l.id, p.id, case when p.full_name like '%-1' then 'owner' else 'cohabitant' end
         from persons p join lots l on l.code = 'UF ' || split_part(substr(p.full_name, 8), '-', 1)`,
      [c],
    );
    await client.query(
      `insert into vehicles (community_id, lot_id, plate, brand)
       select $1, id, 'AA' || lpad(row_number() over ()::text, 3, '0') || 'BB', 'Fiat' from lots`,
      [c],
    );

    // Un turno por día, y cada día POR_DIA ingresos con su salida: 60 % vecinos, el resto visitas.
    await client.query(
      `insert into shifts (community_id, guard_post_id, user_id, started_at, ended_at)
       select $1, $2, $3, d, d + interval '23 hours 59 minutes'
         from generate_series(date_trunc('day', now()) - make_interval(days => $4), date_trunc('day', now()) - interval '1 day', interval '1 day') d`,
      [c, post, guard.id, DAYS],
    );
    await client.query(`create temp table lot_list on commit drop as select row_number() over (order by code) as n, id from lots`);
    await client.query(
      `with g as materialized (select gen_random_uuid() as id, s.id as shift_id, s.started_at, i
                                 from shifts s, generate_series(1, $4::int) i)
       insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                              method, category, full_name, document_number, plate, lot_id, person_id, basis)
       select g.id, g.id, $1, 'entry', g.started_at + make_interval(mins => (g.i * 37) % 1380), g.shift_id, $2, $3,
              'manual', case when g.i % 5 < 3 then 'resident' else 'visit' end,
              case when g.i % 5 < 3 then 'Vecino' else 'Visita ' || (g.i % 5000) end,
              case when g.i % 5 < 3 then null else (30000000 + g.i % 5000)::text end,
              case when g.i % 3 = 0 then 'AC' || lpad((g.i % 900)::text, 3, '0') || 'DE' end,
              ll.id, null, 'registry'
         from g join lot_list ll on ll.n = 1 + (g.i * 7 + extract(doy from g.started_at)::int) % $5`,
      [c, post, guard.id, PER_DAY, LOTS],
    );
    await client.query(
      `with x as materialized (select gen_random_uuid() as new_id, m.* from movements m where m.direction = 'entry')
       insert into movements (id, origin_id, community_id, direction, occurred_at, shift_id, guard_post_id, guard_user_id,
                              method, category, full_name, document_number, plate, lot_id, entry_origin_id)
       select new_id, new_id, community_id, 'exit', least(occurred_at + interval '2 hours', now() - interval '1 minute'), shift_id,
              guard_post_id, guard_user_id, method, category, full_name, document_number, plate, lot_id, id
         from x`,
    );
    await client.query(
      `insert into audit_log (at, actor_user_id, community_id, action, entity, entity_id, detail)
       select occurred_at, guard_user_id, community_id, 'movement.' || direction, 'movement', id::text, jsonb_build_object('fullName', full_name)
         from movements`,
    );
    await client.query('commit');
    return { communityId: c, adminEmail: admin.email, guardEmail: guard.email };
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  const owner = new Pool({ connectionString: OWNER, max: 2 });
  console.log('Vaciando y migrando la base de carga…');
  await owner.query('drop schema public cascade; create schema public authorization surpass; grant usage on schema public to surpass_app');
  await runMigrations(owner);
  console.log(`Sembrando ${LOTS} UF y ${DAYS} días de ${PER_DAY} ingresos con su salida…`);
  const started = Date.now();
  const { communityId, adminEmail, guardEmail } = await seed(owner);
  const counts = await owner.query<{ movements: string; audit: string }>(
    `select set_config('app.community_id', $1, false),
            (select count(*) from movements) as movements, (select count(*) from audit_log) as audit`,
    [communityId],
  );
  console.log(`Listo en ${Math.round((Date.now() - started) / 1000)} s: ${counts.rows[0].movements} movimientos, ${counts.rows[0].audit} de auditoría.`);
  await owner.query('analyze');

  const app = await createApp({ databaseUrl: APP, jwtSecret: 'x'.repeat(40), logger: false, requireSecondFactor: false });
  await app.listen(0);
  const base = await app.getUrl();
  const login = async (email: string) => {
    const res = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    return ((await res.json()) as { accessToken: string }).accessToken;
  };
  const tokens = { admin: await login(adminEmail), guard: await login(guardEmail) };
  // El guardia abre su turno de hoy, como en el puesto.
  const posts = (await (
    await fetch(`${base}/communities/${communityId}/guard/posts`, { headers: { authorization: `Bearer ${tokens.guard}` } })
  ).json()) as { id: string }[];
  await fetch(`${base}/communities/${communityId}/shifts`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tokens.guard}`, 'content-type': 'application/json' },
    body: JSON.stringify({ guardPostId: posts[0]?.id }),
  });

  const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
  const cases: [string, 'admin' | 'guard', string, unknown?][] = [
    ['Puesto: buscar por apellido', 'guard', 'guard/lookup', { query: 'Vecino 250' }],
    ['Puesto: buscar por documento', 'guard', 'guard/lookup', { query: '30001234' }],
    ['Puesto: buscar por patente', 'guard', 'guard/lookup', { query: 'AC123DE' }],
    ['Puesto: adentro ahora', 'guard', 'movements/inside'],
    ['Puesto: esperados de hoy', 'guard', 'guard/expected'],
    ['Puesto: paquete sin conexión', 'guard', 'guard/offline-package'],
    ['Movimientos (lista)', 'admin', 'movements'],
    ['Historial de un documento', 'admin', 'movements/history?document=30001234'],
    ['Historial de una patente', 'admin', 'movements/history?plate=AC123DE'],
    ['Reporte de movimientos, un mes', 'admin', `reports/movements?from=${day(30)}&to=${day(0)}`],
    ['Reporte de movimientos, un año', 'admin', `reports/movements?from=${day(364)}&to=${day(0)}`],
    ['Planilla de movimientos, un mes', 'admin', `reports/movements/export?from=${day(30)}&to=${day(0)}`],
    ['Totales, un año', 'admin', `reports/totals?from=${day(364)}&to=${day(0)}`],
    ['Permanencias excedidas, un año', 'admin', `reports/overstays?from=${day(364)}&to=${day(0)}`],
    ['Auditoría del barrio', 'admin', 'audit'],
    ['Padrón (UF)', 'admin', 'lots'],
    ['Padrón (personas)', 'admin', 'persons'],
  ];

  console.log('\nPantalla                               mediana   peor   respuesta');
  const slow: string[] = [];
  for (const [name, who, path, body] of cases) {
    const times: number[] = [];
    let status = 0;
    for (let i = 0; i < 7; i++) {
      const t = performance.now();
      const res = await fetch(`${base}/communities/${communityId}/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${tokens[who]}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      await res.arrayBuffer();
      status = res.status;
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    const median = Math.round(times[3]);
    const worst = Math.round(times[6]);
    console.log(`${name.padEnd(38)} ${String(median).padStart(6)} ms ${String(worst).padStart(6)} ms   ${status}`);
    if (median > SLOW_MS) slow.push(name);
  }
  console.log(slow.length ? `\nPasan de ${SLOW_MS} ms: ${slow.join(', ')}` : `\nTodas por debajo de ${SLOW_MS} ms.`);
  await app.close();
  await owner.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
