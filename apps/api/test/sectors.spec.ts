import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import {
  TestUser,
  appDatabase,
  createCommunity,
  createGate,
  createTestApp,
  createUser,
  login,
  unique,
} from './helpers';

/** JPEG de 480 × 640 armado a mano: comienzo, bloque con el tamaño (SOF0) y cierre. */
const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x80, 0x01, 0xe0, 0x03,
  0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
]);
const photo = `data:image/jpeg;base64,${JPEG.toString('base64')}`;

/** Día de la semana (0 = domingo) y hora de ahora en Argentina, como los cuenta la API. */
function argentinaNow(): { day: number; hour: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Argentina/Buenos_Aires',
    weekday: 'short',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const weekday = parts.find((p) => p.type === 'weekday')!.value;
  return {
    day: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday),
    hour: Number(parts.find((p) => p.type === 'hour')!.value),
  };
}
const hh = (h: number) => `${String(((h % 24) + 24) % 24).padStart(2, '0')}:00`;

/**
 * Sectores del barrio: gimnasio, sauna, playroom, SUM. Cada uno con sus equipos (faciales,
 * lectores), sus días y horario y quiénes entran. La administración y el jefe de seguridad pueden
 * dejar a una persona o a una UF sin entrar a un sector, con motivo. El equipo de un sector abre
 * solo: no registra un ingreso al barrio ni pide guardia de turno.
 */
describe('sectores del barrio', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  let uf20: string;
  let uf21: string;
  let post: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    barrio: string,
    text: string,
    params: unknown[] = [],
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  const auditOf = (action: string) =>
    sql<{ detail: Record<string, unknown> }>(
      barrioA,
      'select detail from audit_log where community_id = $1 and action = $2 order by id',
      [barrioA, action],
    );

  let seq = 0;
  const dni = () => String(52_000_000 + (Date.now() % 100_000) * 10 + (seq++ % 1000)).slice(0, 8);
  type Body = Record<string, unknown>;

  const person = async (fullName: string, lotId: string, kind: string, documentNumber = dni()) => {
    const [p] = await sql(
      barrioA,
      'insert into persons (community_id, full_name, document_number) values ($1, $2, $3) returning id',
      [barrioA, fullName, documentNumber],
    );
    await sql(barrioA, 'insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)', [
      barrioA,
      lotId,
      p.id,
      kind,
    ]);
    return { id: p.id, dni: documentNumber };
  };
  const createSector = (body: Body, who = 'adminA', barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/sectors`)
      .set(as(who))
      .send(body);
  const sector = async (over: Body = {}) => {
    const res = await createSector({ name: 'Sector ' + unique('s'), ...over });
    expect(res.status).toBe(201);
    return res.body as { id: string; name: string };
  };
  const device = async (sectorId: string, over: Body = {}) => {
    const res = await api()
      .post(`${base()}/devices`)
      .set(as('support'))
      .send({
        sectorId,
        name: 'Facial ' + unique('f'),
        brand: 'zkteco',
        kind: 'face_terminal',
        direction: 'entry',
        ...over,
      });
    expect(res.status).toBe(201);
    return res.body as { id: string; key: string };
  };
  const read = async (key: string, value: string) => {
    const res = await api().post('/device-agent/reads').set('x-device-key', key).send({ value });
    expect(res.status).toBe(201);
    return res.body as { decision: string; reason: string; fullName: string | null; movementId: string | null };
  };
  const block = (sectorId: string, body: Body, who = 'adminA') =>
    api().post(`${base()}/sectors/${sectorId}/blocks`).set(as(who)).send(body);

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio con Sectores' });
    barrioB = await createCommunity(db);
    [{ id: uf20 }] = await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioA,
      '20',
    ]);
    [{ id: uf21 }] = await sql(barrioA, 'insert into lots (community_id, code) values ($1, $2) returning id', [
      barrioA,
      '21',
    ]);
    Object.assign(users, {
      support: await createUser(db, { role: 'super_admin' }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
    const gate = await createGate(db, barrioA, 'Acceso principal');
    [{ id: post }] = await sql(
      barrioA,
      'insert into guard_posts (community_id, gate_id, name) values ($1, $2, $3) returning id',
      [barrioA, gate, 'Garita'],
    );
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('armar los sectores', () => {
    test('la administración da de alta un sector con quiénes entran, días y horario; se audita', async () => {
      const res = await createSector({
        name: 'Gimnasio',
        audience: ['owner', 'cohabitant', 'tenant'],
        days: [1, 2, 3, 4, 5],
        opensAt: '07:00',
        closesAt: '22:00',
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        name: 'Gimnasio',
        audience: ['owner', 'cohabitant', 'tenant'],
        days: [1, 2, 3, 4, 5],
        opensAt: '07:00',
        closesAt: '22:00',
        retiredAt: null,
        devices: [],
        activeBlocks: 0,
      });
      const list = await api().get(`${base()}/sectors`).set(as('adminA')).expect(200);
      expect(list.body.map((s: Body) => s.name)).toContain('Gimnasio');
      expect((await auditOf('sector.create')).at(-1)?.detail).toMatchObject({ name: 'Gimnasio' });
    });

    test('sin decir nada, entran los residentes todos los días a toda hora', async () => {
      const s = await sector();
      expect(s).toMatchObject({ audience: ['owner', 'cohabitant', 'tenant'], days: [0, 1, 2, 3, 4, 5, 6], opensAt: null });
    });

    test.each([
      ['sin nombre', { name: '' }],
      ['un vínculo que no existe', { name: 'X', audience: ['vecino'] }],
      ['nadie que entre', { name: 'X', audience: [] }],
      ['un día que no existe', { name: 'X', days: [7] }],
      ['ningún día', { name: 'X', days: [] }],
      ['apertura sin cierre', { name: 'X', opensAt: '08:00' }],
      ['abre y cierra a la misma hora', { name: 'X', opensAt: '08:00', closesAt: '08:00' }],
    ])('rechaza %s', async (_name, body) => {
      expect((await createSector(body)).status).toBe(400);
    });

    test('no se repite el nombre de un sector en servicio', async () => {
      await sector({ name: 'Sauna' });
      const again = await createSector({ name: 'sauna' });
      expect(again.status).toBe(409);
    });

    test('se corrige el horario y se da de baja y se reactiva; nada se borra', async () => {
      const s = await sector({ name: 'Playroom ' + unique('p') });
      const fixed = await api()
        .post(`${base()}/sectors/${s.id}`)
        .set(as('adminA'))
        .send({ name: s.name, audience: ['owner', 'tenant'], days: [0, 6], opensAt: '10:00', closesAt: '20:00' });
      expect(fixed.status).toBe(201);
      expect(fixed.body).toMatchObject({ audience: ['owner', 'tenant'], days: [0, 6], opensAt: '10:00' });
      await api().post(`${base()}/sectors/${s.id}/retire`).set(as('adminA')).expect(201);
      const list = await api().get(`${base()}/sectors`).set(as('adminA')).expect(200);
      expect(list.body.find((x: Body) => x.id === s.id).retiredAt).not.toBeNull();
      await api().post(`${base()}/sectors/${s.id}/reactivate`).set(as('adminA')).expect(201);
      expect((await auditOf('sector.retire')).length).toBeGreaterThan(0);
      expect((await auditOf('sector.update')).length).toBeGreaterThan(0);
    });

    test('arman sectores la administración y soporte; el jefe de seguridad los ve; la guardia y el vecino no', async () => {
      await createSector({ name: unique('Jefe') }, 'chiefA').expect(403);
      await createSector({ name: unique('Guardia') }, 'guardA').expect(403);
      await createSector({ name: unique('Soporte') }, 'support').expect(201);
      await createSector({ name: unique('Otro') }, 'adminB', barrioA).expect(403);
      await api().get(`${base()}/sectors`).set(as('chiefA')).expect(200);
      await api().get(`${base()}/sectors`).set(as('guardA')).expect(403);
      await api().get(`${base()}/sectors`).set(as('ownerA')).expect(403);
      const theirs = await api().get(`${base(barrioB)}/sectors`).set(as('adminB')).expect(200);
      expect(theirs.body).toEqual([]);
    });
  });

  describe('equipos de un sector', () => {
    test('soporte pone un facial en un sector en vez de en un puesto; el sector lo muestra', async () => {
      const s = await sector({ name: 'Gimnasio ' + unique('g') });
      const d = await device(s.id);
      const list = await api().get(`${base()}/devices`).set(as('support')).expect(200);
      expect(list.body.find((x: Body) => x.id === d.id)).toMatchObject({
        sectorId: s.id,
        sectorName: s.name,
        guardPostId: null,
      });
      const sectors = await api().get(`${base()}/sectors`).set(as('adminA')).expect(200);
      expect(sectors.body.find((x: Body) => x.id === s.id).devices).toEqual([
        expect.objectContaining({ id: d.id, kind: 'face_terminal' }),
      ]);
    });

    test('un equipo va en un puesto o en un sector, uno de los dos', async () => {
      const s = await sector();
      const both = await api()
        .post(`${base()}/devices`)
        .set(as('support'))
        .send({ guardPostId: post, sectorId: s.id, name: 'X', brand: 'zkteco', kind: 'face_terminal', direction: 'entry' });
      expect(both.status).toBe(400);
      const none = await api()
        .post(`${base()}/devices`)
        .set(as('support'))
        .send({ name: 'X', brand: 'zkteco', kind: 'face_terminal', direction: 'entry' });
      expect(none.status).toBe(400);
      const other = await createSector({ name: unique('B') }, 'adminB', barrioB).expect(201);
      const foreign = await api()
        .post(`${base()}/devices`)
        .set(as('support'))
        .send({ sectorId: other.body.id, name: 'X', brand: 'zkteco', kind: 'face_terminal', direction: 'entry' });
      expect(foreign.status).toBe(404);
    });

    test('el facial de un sector abre solo a quien corresponde, sin guardia y sin registrar un ingreso al barrio', async () => {
      const s = await sector({ name: 'Sauna ' + unique('s') });
      const d = await device(s.id);
      const vecina = await person('Vera Residente', uf20, 'owner');
      const result = await read(d.key, vecina.dni);
      expect(result).toMatchObject({ decision: 'opened', fullName: 'Vera Residente', movementId: null });
      expect(result.reason).toContain(s.name);
      const cmds = await api().get('/device-agent/commands').set('x-device-key', d.key).expect(200);
      expect(cmds.body).toHaveLength(1);
      const moves = await sql(barrioA, 'select id from movements where person_id = $1', [vecina.id]);
      expect(moves).toHaveLength(0);
    });

    test('quien no es del público del sector no entra, y lo que no figura tampoco', async () => {
      const s = await sector({ audience: ['owner', 'cohabitant', 'tenant'] });
      const d = await device(s.id);
      const empleada = await person('Ema Empleada', uf20, 'employee');
      const r = await read(d.key, empleada.dni);
      expect(r.decision).toBe('refused');
      expect(r.reason).toMatch(/no es para/);
      const nadie = await read(d.key, dni());
      expect(nadie.decision).toBe('refused');
      expect(nadie.reason).toMatch(/No figura/);
    });

    test('fuera de los días o del horario no abre', async () => {
      const now = argentinaNow();
      const closedToday = await sector({ days: [(now.day + 1) % 7] });
      const d1 = await device(closedToday.id);
      const vecino = await person('Hugo Horario', uf20, 'cohabitant');
      const r1 = await read(d1.key, vecino.dni);
      expect(r1.decision).toBe('refused');
      expect(r1.reason).toMatch(/no abre hoy/);
      const later = await sector({ opensAt: hh(now.hour + 2), closesAt: hh(now.hour + 3) });
      const d2 = await device(later.id);
      const r2 = await read(d2.key, vecino.dni);
      expect(r2.decision).toBe('refused');
      expect(r2.reason).toMatch(/abre de/);
      const open = await sector({ opensAt: hh(now.hour), closesAt: hh(now.hour + 2) });
      const d3 = await device(open.id);
      expect((await read(d3.key, vecino.dni)).decision).toBe('opened');
    });

    test('un horario que pasa la medianoche abre de noche', async () => {
      const now = argentinaNow();
      const night = await sector({ opensAt: hh(now.hour - 1), closesAt: hh(now.hour - 3) });
      const d = await device(night.id);
      const vecino = await person('Nora Noche', uf20, 'owner');
      expect((await read(d.key, vecino.dni)).decision).toBe('opened');
    });

    test('la salida de un sector abre a cualquiera del padrón, aunque esté cerrado o bloqueado', async () => {
      const now = argentinaNow();
      const s = await sector({ days: [(now.day + 1) % 7] });
      const exit = await device(s.id, { direction: 'exit' });
      const vecino = await person('Saúl Sale', uf20, 'owner');
      await block(s.id, { personId: vecino.id, reason: 'Rompió una máquina' }).expect(201);
      expect((await read(exit.key, vecino.dni)).decision).toBe('opened');
      expect((await read(exit.key, dni())).decision).toBe('refused');
    });

    test('quien tiene prohibido entrar al barrio tampoco entra a un sector', async () => {
      const s = await sector();
      const d = await device(s.id);
      const vecino = await person('Bruno Bloqueado', uf20, 'owner');
      await api()
        .post(`${base()}/blocks`)
        .set(as('adminA'))
        .send({ personId: vecino.id, fullName: 'Bruno Bloqueado', reason: 'Orden judicial' })
        .expect(201);
      const r = await read(d.key, vecino.dni);
      expect(r.decision).toBe('refused');
      expect(r.reason).toContain('Orden judicial');
    });

    test('el sector dado de baja no abre', async () => {
      const s = await sector();
      const d = await device(s.id);
      const vecino = await person('Dalia Baja', uf20, 'owner');
      await api().post(`${base()}/sectors/${s.id}/retire`).set(as('adminA')).expect(201);
      const r = await read(d.key, vecino.dni);
      expect(r.decision).toBe('refused');
      expect(r.reason).toMatch(/dado de baja/);
    });
  });

  describe('bloqueos por sector', () => {
    test('se bloquea a una persona de un sector con motivo: no entra ahí y sí en los demás', async () => {
      const gym = await sector({ name: 'Gym ' + unique('g') });
      const sauna = await sector({ name: 'Sauna ' + unique('s') });
      const dGym = await device(gym.id);
      const dSauna = await device(sauna.id);
      const vecino = await person('Iván Bloqueado', uf20, 'owner');
      const res = await block(gym.id, { personId: vecino.id, reason: 'Deuda del gimnasio', validUntil: null });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ personId: vecino.id, fullName: 'Iván Bloqueado', state: 'active' });
      const r = await read(dGym.key, vecino.dni);
      expect(r.decision).toBe('refused');
      expect(r.reason).toContain('Deuda del gimnasio');
      expect((await read(dSauna.key, vecino.dni)).decision).toBe('opened');
      expect((await auditOf('sector_block.create')).at(-1)?.detail).toMatchObject({ fullName: 'Iván Bloqueado' });
      expect((await auditOf('sector_block.hit')).length).toBeGreaterThan(0);
    });

    test('bloquear una UF deja afuera a todos los de esa UF', async () => {
      const s = await sector();
      const d = await device(s.id);
      const a = await person('Ana UF21', uf21, 'owner');
      const b = await person('Beto UF21', uf21, 'cohabitant');
      const otro = await person('Ciro UF20', uf20, 'owner');
      const res = await block(s.id, { lotId: uf21, reason: 'Expensas impagas' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ lotId: uf21, lotCode: '21' });
      expect((await read(d.key, a.dni)).decision).toBe('refused');
      expect((await read(d.key, b.dni)).decision).toBe('refused');
      expect((await read(d.key, otro.dni)).decision).toBe('opened');
    });

    test('un bloqueo se levanta con motivo, una vez; después vuelve a entrar', async () => {
      const s = await sector();
      const d = await device(s.id);
      const vecino = await person('Lola Levanta', uf20, 'owner');
      const made = (await block(s.id, { personId: vecino.id, reason: 'Ruidos' }).expect(201)).body as { id: string };
      await api().post(`${base()}/sector-blocks/${made.id}/lift`).set(as('chiefA')).send({ reason: '' }).expect(400);
      const lifted = await api()
        .post(`${base()}/sector-blocks/${made.id}/lift`)
        .set(as('chiefA'))
        .send({ reason: 'Pidió disculpas' });
      expect(lifted.status).toBe(201);
      expect(lifted.body).toMatchObject({ state: 'lifted', liftReason: 'Pidió disculpas' });
      await api()
        .post(`${base()}/sector-blocks/${made.id}/lift`)
        .set(as('chiefA'))
        .send({ reason: 'Otra vez' })
        .expect(409);
      expect((await read(d.key, vecino.dni)).decision).toBe('opened');
      await expect(sql(barrioA, "update sector_blocks set reason = 'x' where id = $1", [made.id])).rejects.toThrow();
    });

    test('un bloqueo con fecha de fin vencida ya no rige', async () => {
      const s = await sector();
      const d = await device(s.id);
      const vecino = await person('Fede Fecha', uf20, 'owner');
      await block(s.id, { personId: vecino.id, reason: 'Una semana', validUntil: '2020-01-01' }).expect(400);
      const ok = await block(s.id, { personId: vecino.id, reason: 'Hasta hoy', validUntil: localToday() });
      expect(ok.status).toBe(201);
      expect((await read(d.key, vecino.dni)).decision).toBe('refused');
    });

    test('bloquean la administración y el jefe de seguridad; la guardia y el vecino no', async () => {
      const s = await sector();
      const vecino = await person('Pía Permiso', uf20, 'owner');
      await block(s.id, { personId: vecino.id, reason: 'x' }, 'guardA').expect(403);
      await block(s.id, { personId: vecino.id, reason: 'x' }, 'ownerA').expect(403);
      await block(s.id, { personId: vecino.id, reason: 'x' }, 'chiefA').expect(201);
      const list = await api().get(`${base()}/sectors/${s.id}/blocks`).set(as('chiefA')).expect(200);
      expect(list.body).toHaveLength(1);
      await api().get(`${base()}/sectors/${s.id}/blocks`).set(as('guardA')).expect(403);
    });

    test('se bloquea por persona o por UF del barrio, nunca por nombre solo', async () => {
      const s = await sector();
      expect((await block(s.id, { reason: 'Sin a quién' })).status).toBe(400);
      expect((await block(s.id, { personId: '00000000-0000-4000-8000-000000000000', reason: 'x' })).status).toBe(404);
      const vecino = await person('Ramiro Ambos', uf20, 'owner');
      expect((await block(s.id, { personId: vecino.id, lotId: uf20, reason: 'x' })).status).toBe(400);
    });
  });

  describe('fotos y lo que pasó', () => {
    test('el facial de un sector carga solo a quienes pueden entrar ahí', async () => {
      const s = await sector({ audience: ['owner', 'cohabitant', 'tenant'] });
      const d = await device(s.id);
      const vecina = await person('Rita Sector', uf20, 'owner');
      const empleado = await person('Elio Sector', uf20, 'employee');
      const bloqueada = await person('Bea Sector', uf20, 'cohabitant');
      for (const who of [vecina, empleado, bloqueada]) {
        await api().post(`${base()}/persons/${who.id}/photo`).set(as('adminA')).send({ photo, consent: true }).expect(201);
      }
      await block(s.id, { personId: bloqueada.id, reason: 'Sanción' }).expect(201);
      const faces = await api().get('/device-agent/faces').set('x-device-key', d.key).expect(200);
      const ids = faces.body.map((f: Body) => f.personId);
      expect(ids).toContain(vecina.id);
      expect(ids).not.toContain(empleado.id);
      expect(ids).not.toContain(bloqueada.id);
    });

    test('la administración ve las últimas lecturas de un sector', async () => {
      const s = await sector();
      const d = await device(s.id);
      const vecino = await person('Leo Lecturas', uf20, 'owner');
      await read(d.key, vecino.dni);
      const res = await api().get(`${base()}/sectors/${s.id}/reads`).set(as('adminA')).expect(200);
      expect(res.body[0]).toMatchObject({ decision: 'opened', fullName: 'Leo Lecturas', lotCode: '20' });
      await api().get(`${base()}/sectors/${s.id}/reads`).set(as('chiefA')).expect(200);
      await api().get(`${base()}/sectors/${s.id}/reads`).set(as('guardA')).expect(403);
    });
  });
});

function localToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
}
