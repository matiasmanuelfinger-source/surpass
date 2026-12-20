import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { hostIsCurrent } from '../src/authorizations/authorization-data';
import { localToday } from '../src/authorizations/validity';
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

/**
 * Unir dos personas duplicadas del padrón: la que queda se lleva las UF, los vehículos, la foto,
 * la cuenta y los datos que le faltaban. La duplicada deja de figurar, pero su historia no se toca:
 * los movimientos, invitaciones, bloqueos, seguros y votos que tenía siguen valiendo para la que queda.
 */
describe('unir dos personas duplicadas', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};
  const today = localToday();

  type Body = Record<string, unknown>;
  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  const sql = <R extends Record<string, unknown> = { id: string }>(
    text: string,
    params: unknown[] = [],
    barrio = barrioA,
  ) => db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);
  let seq = 0;
  const dni = () => String(60_000_000 + ((Date.now() + seq++ * 7919) % 9_000_000)).slice(0, 8);
  const plate = () =>
    `UN${String(100 + (seq++ % 900))}${'ABCDEFGHIJ'[seq % 10]}${'KLMNOPQRST'[Math.floor(Date.now() / 7) % 10]}`;

  const newLot = async () =>
    (
      await api()
        .post(`${base()}/lots`)
        .set(as('staffA'))
        .send({ code: unique('U') })
        .expect(201)
    ).body.id as string;
  const newPerson = async (body: Body, barrio = barrioA, who = 'staffA') =>
    (
      await api()
        .post(`${base(barrio)}/persons`)
        .set(as(who))
        .send(body)
        .expect(201)
    ).body.id as string;
  const link = async (lotId: string, personId: string, kind = 'owner') =>
    (await api().post(`${base()}/lots/${lotId}/residents`).set(as('staffA')).send({ personId, kind }).expect(201)).body
      .linkId as string;
  const merge = (keepId: string, duplicateId: string, who = 'staffA', barrio = barrioA) =>
    api()
      .post(`${base(barrio)}/persons/${keepId}/merge`)
      .set(as(who))
      .send({ duplicateId });
  const person = async (id: string) => (await api().get(`${base()}/persons/${id}`).set(as('staffA')).expect(200)).body;
  const search = async (term: string) =>
    (await api().get(`${base()}/persons`).query({ search: term }).set(as('staffA')).expect(200)).body as {
      id: string;
    }[];
  const lookup = async (query: string) =>
    (await api().post(`${base()}/guard/lookup`).set(as('guardA')).send({ query }).expect(200)).body as {
      persons: { personId: string }[];
    };

  let onDuty = false;
  const guardOnDuty = async () => {
    if (onDuty) return;
    const gateId = await createGate(db, barrioA, unique('Acceso'));
    const post = await api()
      .post(`${base()}/gates/${gateId}/posts`)
      .set(as('adminA'))
      .send({ name: 'Puesto 1' })
      .expect(201);
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: post.body.id }).expect(201);
    onDuty = true;
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db, { name: 'Barrio de los Duplicados' });
    barrioB = await createCommunity(db);
    Object.assign(users, {
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      owner2A: await createUser(db, { role: 'owner', communityId: barrioA }),
      staffB: await createUser(db, { role: 'community_staff', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  test('la que queda se lleva las UF, los vehículos y los datos que le faltaban; la duplicada deja de figurar', async () => {
    const document = dni();
    const keep = await newPerson({ fullName: 'Juana Pérez' });
    const dup = await newPerson({
      fullName: 'Juana Perez',
      documentNumber: document,
      phone: '11 4444-5555',
      birthDate: '1975-03-02',
    });
    const uf1 = await newLot();
    const uf2 = await newLot();
    await link(uf1, keep);
    await link(uf2, dup, 'cohabitant');
    const car = plate();
    await api().post(`${base()}/vehicles`).set(as('staffA')).send({ plate: car, personId: dup }).expect(201);

    const res = await merge(keep, dup);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: keep,
      fullName: 'Juana Pérez',
      documentNumber: document,
      phone: '11 4444-5555',
      birthDate: '1975-03-02',
      mergedInto: null,
    });
    expect((res.body.lots as { lotId: string }[]).map((l) => l.lotId).sort()).toEqual([uf1, uf2].sort());
    expect(await sql<{ person_id: string }>('select person_id from vehicles where plate = $1', [car])).toEqual([
      { person_id: keep },
    ]);

    // La duplicada sigue existiendo para su historia, pero apunta a la que queda.
    const gone = await person(dup);
    expect(gone).toMatchObject({ mergedInto: { id: keep, fullName: 'Juana Pérez' }, documentNumber: null, lots: [] });
    expect((await search('Juana')).map((p) => p.id)).toEqual([keep]);
    expect((await search(document)).map((p) => p.id)).toEqual([keep]);
    expect((await lookup('Juana Pere')).persons.map((p) => p.personId)).toEqual([keep]);

    const audit = await sql<{ detail: Body }>(
      "select detail from audit_log where action = 'person.merge' and entity_id = $1",
      [keep],
    );
    expect(audit).toEqual([{ detail: expect.objectContaining({ duplicateId: dup, links: 1, vehicles: 1 }) }]);
  });

  test('si las dos estaban en la misma UF con el mismo vínculo, queda uno solo y el grupo familiar pasa a ese', async () => {
    const uf = await newLot();
    const keep = await newPerson({ fullName: 'Pablo Duplicado' });
    const dup = await newPerson({ fullName: 'Pablo Duplicado bis' });
    const keepLink = await link(uf, keep);
    const dupLink = await link(uf, dup);
    const kid = await newPerson({ fullName: 'Hijo de Pablo' });
    await sql(
      `insert into lot_links (community_id, lot_id, person_id, kind, household_link_id)
       values ($1, $2, $3, 'cohabitant', $4) returning id`,
      [barrioA, uf, kid, dupLink],
    );
    await merge(keep, dup).expect(201);
    const links = await sql<{ id: string; person_id: string; household_link_id: string | null }>(
      'select id, person_id, household_link_id from lot_links where lot_id = $1 order by kind',
      [uf],
    );
    expect(links).toEqual([
      { id: expect.any(String), person_id: kid, household_link_id: keepLink },
      { id: keepLink, person_id: keep, household_link_id: null },
    ]);
  });

  test('la cuenta del portal pasa a la que queda, y la foto también si no tenía', async () => {
    const uf = await newLot();
    const keep = await newPerson({ fullName: 'Lola Cuenta' });
    const dup = await newPerson({ fullName: 'Lola Cuenta Dup' });
    await link(uf, dup);
    await sql('update persons set user_id = $2 where id = $1', [dup, users.owner2A.id]);
    await sql(
      `insert into person_photos (community_id, person_id, content, uploaded_by, uploaded_by_name)
       values ($1, $2, decode('ffd8ffd9', 'hex'), $3, 'Alguien') returning id`,
      [barrioA, dup, users.staffA.id],
    );
    await merge(keep, dup).expect(201);
    expect(await person(keep)).toMatchObject({ hasAccount: true, photo: expect.anything() });
    expect(await person(dup)).toMatchObject({ hasAccount: false, photo: null });
    // La vecina sigue entrando a su portal con su UF.
    const portal = await api().get(`${base()}/portal`).set(as('owner2A')).expect(200);
    expect(JSON.stringify(portal.body)).toContain(uf);
  });

  test('la historia queda con la duplicada: su movimiento no cambia y no se puede borrar', async () => {
    const uf = await newLot();
    const keep = await newPerson({ fullName: 'Hugo Historia' });
    const dup = await newPerson({ fullName: 'Hugo Historia Viejo' });
    await link(uf, dup);
    await guardOnDuty();
    const exit = await api()
      .post(`${base()}/movements/exits`)
      .set(as('guardA'))
      .send({ personId: dup, lotId: uf })
      .expect(201);
    await merge(keep, dup).expect(201);
    expect(await sql<{ person_id: string }>('select person_id from movements where id = $1', [exit.body.id])).toEqual([
      { person_id: dup },
    ]);
    expect((await api().delete(`${base()}/persons/${dup}`).set(as('staffA'))).status).toBe(409);
  });

  test('un bloqueo de la duplicada frena a la que queda', async () => {
    const uf = await newLot();
    const keep = await newPerson({ fullName: 'Beto Bloqueado' });
    const dup = await newPerson({ fullName: 'Beto Bloqueado Dup' });
    await link(uf, keep, 'cohabitant');
    await api()
      .post(`${base()}/blocks`)
      .set(as('chiefA'))
      .send({ fullName: 'Beto Bloqueado Dup', personId: dup, reason: 'Robó en una obra' })
      .expect(201);
    await merge(keep, dup).expect(201);
    await guardOnDuty();
    const res = await api().post(`${base()}/movements/entries`).set(as('guardA')).send({ personId: keep, lotId: uf });
    expect(res.body.code).toBe('blocked');
  });

  test('las invitaciones que hizo la duplicada siguen valiendo', async () => {
    const uf = await newLot();
    const keep = await newPerson({ fullName: 'Ivana Invita' });
    const dup = await newPerson({ fullName: 'Ivana Invita Dup' });
    await link(uf, dup);
    await sql('update persons set user_id = $2 where id = $1', [dup, users.ownerA.id]);
    const invitation = await api()
      .post(`${base()}/lots/${uf}/authorizations`)
      .set(as('ownerA'))
      .send({ kind: 'single', guestName: 'Invitado', date: today })
      .expect(201);
    await merge(keep, dup).expect(201);
    expect(
      await sql<{ current: boolean }>(`select ${hostIsCurrent('a')} as current from authorizations a where a.id = $1`, [
        invitation.body.id,
      ]),
    ).toEqual([{ current: true }]);
  });

  test('el seguro cargado a la duplicada cuenta para la que queda', async () => {
    const keep = await newPerson({ fullName: 'Sergio Seguro' });
    const dup = await newPerson({ fullName: 'Sergio Seguro Dup' });
    await sql(
      `insert into insurance_documents (community_id, person_id, insurer, valid_until, content_type, content, uploaded_by, uploaded_by_name)
       values ($1, $2, 'La Aseguradora', '2099-01-01', 'application/pdf', decode('25504446', 'hex'), $3, 'Alguien')
       returning id`,
      [barrioA, dup, users.staffA.id],
    );
    await merge(keep, dup).expect(201);
    expect((await person(keep)).insuranceUntil).toBe('2099-01-01');
    const docs = await api().get(`${base()}/persons/${keep}/insurance-documents`).set(as('staffA')).expect(200);
    expect(docs.body).toHaveLength(1);
  });

  test('quien votó como la duplicada no vuelve a votar en la misma encuesta', async () => {
    const uf = await newLot();
    const keep = await newPerson({ fullName: 'Vera Vota' });
    const dup = await newPerson({ fullName: 'Vera Vota Dup' });
    await link(uf, dup);
    const voter = await createUser(db, { role: 'owner', communityId: barrioA });
    tokens.voter = await login(app, voter);
    await sql('update persons set user_id = $2 where id = $1', [dup, voter.id]);
    const poll = (
      await api()
        .post(`${base()}/polls`)
        .set(as('adminA'))
        .send({
          title: '¿Pintamos la garita?',
          kind: 'per_person',
          options: ['Sí', 'No'],
          closesAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        })
        .expect(201)
    ).body as { id: string; options: { id: string }[] };
    const vote = () =>
      api().post(`${base()}/polls/${poll.id}/votes`).set(as('voter')).send({ optionId: poll.options[0].id });
    await vote().expect(201);
    await merge(keep, dup).expect(201);
    const again = await vote();
    expect(again.status).toBe(409);
    expect(again.body.message).toBe('Ya votaste.');
  });

  describe('lo que no se puede', () => {
    test('unir a una persona consigo misma', async () => {
      const keep = await newPerson({ fullName: 'Sola' });
      const res = await merge(keep, keep);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Elegí dos personas distintas.');
    });

    test('unir dos personas que tienen cuenta del portal', async () => {
      const keep = await newPerson({ fullName: 'Con Cuenta 1' });
      const dup = await newPerson({ fullName: 'Con Cuenta 2' });
      const u1 = await createUser(db, { role: 'owner', communityId: barrioA });
      const u2 = await createUser(db, { role: 'owner', communityId: barrioA });
      await sql('update persons set user_id = $2 where id = $1', [keep, u1.id]);
      await sql('update persons set user_id = $2 where id = $1', [dup, u2.id]);
      const res = await merge(keep, dup);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        'Las dos personas tienen cuenta del portal. Quitale el acceso a la duplicada desde Usuarios y después unilas.',
      );
    });

    test('unir dos personas con documentos distintos', async () => {
      const keep = await newPerson({ fullName: 'Doc Uno', documentNumber: dni() });
      const dup = await newPerson({ fullName: 'Doc Dos', documentNumber: dni() });
      const res = await merge(keep, dup);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        'Las dos personas tienen documentos distintos. Corregí el que está mal antes de unirlas.',
      );
    });

    test('unir a quien ya se unió a otra', async () => {
      const a = await newPerson({ fullName: 'Primera' });
      const b = await newPerson({ fullName: 'Segunda' });
      const c = await newPerson({ fullName: 'Tercera' });
      await merge(a, b).expect(201);
      expect((await merge(c, b)).body.message).toBe('Esa persona ya se unió a otra del padrón.');
      expect((await merge(b, c)).status).toBe(409);
    });

    test('una persona de otro barrio no existe, y la guardia y el vecino no unen', async () => {
      const keep = await newPerson({ fullName: 'Local' });
      const other = await newPerson({ fullName: 'De afuera' }, barrioB, 'staffB');
      expect((await merge(keep, other)).status).toBe(404);
      const dup = await newPerson({ fullName: 'Local Dup' });
      expect((await merge(keep, dup, 'guardA')).status).toBe(403);
      expect((await merge(keep, dup, 'ownerA')).status).toBe(403);
      expect((await merge(keep, dup, 'staffA', barrioB)).status).toBe(403);
      expect(
        (await api().post(`${base()}/persons/${keep}/merge`).set(as('staffA')).send({ duplicateId: 'x' })).status,
      ).toBe(400);
    });
  });
});
