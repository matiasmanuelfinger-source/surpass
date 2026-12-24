import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, unique } from './helpers';

describe('padrón de un barrio', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  /** DNI de 8 dígitos distinto en cada llamada. */
  let dniSeq = 0;
  const dni = () => String(40_000_000 + (Date.now() % 1_000_000) * 10 + (dniSeq++ % 10)).slice(0, 8);
  /** Patente con formato actual, distinta en cada llamada. */
  let plateSeq = 0;
  const plate = () => `AB${String(100 + (plateSeq++ % 900))}${unique('x').slice(-2).toUpperCase().replace(/[^A-Z]/g, 'Z')}`;

  const newLot = async (code = unique('L')) =>
    (await api().post(`${base()}/lots`).set(as('staffA')).send({ code }).expect(201)).body.id as string;
  const newPerson = async (barrio = barrioA, who = 'staffA') =>
    (
      await api()
        .post(`${base(barrio)}/persons`)
        .set(as(who))
        .send({ fullName: 'Persona de Prueba', documentNumber: dni() })
        .expect(201)
    ).body.id as string;

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    const users: Record<string, TestUser> = {
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      staffB: await createUser(db, { role: 'community_staff', communityId: barrioB }),
    };
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('lotes', () => {
    test('el administrativo crea una UF y lo ve en la lista', async () => {
      const code = unique('Lote');
      const created = await api().post(`${base()}/lots`).set(as('staffA')).send({ code, block: 'Manzana 4' });
      expect(created.status).toBe(201);
      expect(created.body).toEqual({
        id: expect.any(String),
        code,
        block: 'Manzana 4',
        status: 'occupied',
        notes: null,
        curfewTime: null,
        areaM2: null,
        retiredAt: null,
        retiredReason: null,
        mergedInto: null,
        mergedIntoCode: null,
      });
      const list = await api().get(`${base()}/lots`).set(as('staffA'));
      expect(list.body).toContainEqual({ ...created.body, residentCount: 0, holder: null });
    });

    test('un código de UF repetido en el barrio responde 409', async () => {
      const code = unique('Rep');
      await api().post(`${base()}/lots`).set(as('staffA')).send({ code }).expect(201);
      const again = await api().post(`${base()}/lots`).set(as('staffA')).send({ code });
      expect(again.status).toBe(409);
    });

    test('el mismo código puede usarse en otro barrio', async () => {
      const code = unique('Compartido');
      await api().post(`${base()}/lots`).set(as('staffA')).send({ code }).expect(201);
      const other = await api().post(`${base(barrioB)}/lots`).set(as('staffB')).send({ code });
      expect(other.status).toBe(201);
    });

    test('un guardia puede consultar las UF pero no crearlos', async () => {
      const read = await api().get(`${base()}/lots`).set(as('guardA'));
      const write = await api().post(`${base()}/lots`).set(as('guardA')).send({ code: unique('G') });
      expect(read.status).toBe(200);
      expect(write.status).toBe(403);
    });

    test('un propietario no puede listar el padrón', async () => {
      const res = await api().get(`${base()}/lots`).set(as('ownerA'));
      expect(res.status).toBe(403);
    });

    test('el administrativo de otro barrio no puede leer ni escribir este padrón', async () => {
      const read = await api().get(`${base()}/lots`).set(as('staffB'));
      const write = await api().post(`${base()}/lots`).set(as('staffB')).send({ code: unique('X') });
      expect(read.status).toBe(403);
      expect(write.status).toBe(403);
    });

    test('se puede cambiar el estado y las notas de una UF', async () => {
      const lotId = await newLot();
      const res = await api()
        .patch(`${base()}/lots/${lotId}`)
        .set(as('staffA'))
        .send({ status: 'under_construction', notes: 'Obra hasta marzo' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id: lotId, status: 'under_construction', notes: 'Obra hasta marzo' });
    });

    test('un estado desconocido responde 400', async () => {
      const lotId = await newLot();
      const res = await api().patch(`${base()}/lots/${lotId}`).set(as('staffA')).send({ status: 'demolido' });
      expect(res.status).toBe(400);
    });

    test('una UF de otro barrio pedido por la ruta de este responde 404', async () => {
      const lotOfB = (await api().post(`${base(barrioB)}/lots`).set(as('staffB')).send({ code: unique('B') }).expect(201)).body.id;
      const res = await api().get(`${base()}/lots/${lotOfB}`).set(as('staffA'));
      expect(res.status).toBe(404);
    });

    test('crear una UF deja una entrada de auditoría', async () => {
      const code = unique('Aud');
      const created = await api().post(`${base()}/lots`).set(as('staffA')).send({ code });
      const entries = await db.withCommunity(barrioA, async (tx) => {
        const { rows } = await tx.query("select action, detail from audit_log where entity = 'lot' and entity_id = $1", [
          created.body.id,
        ]);
        return rows;
      });
      expect(entries).toEqual([{ action: 'lot.create', detail: { code } }]);
    });
  });

  describe('personas', () => {
    test('al crear una persona el DNI se guarda sin puntos ni espacios', async () => {
      const number = dni();
      const dotted = `${number.slice(0, 2)}.${number.slice(2, 5)}.${number.slice(5)}`;
      const res = await api()
        .post(`${base()}/persons`)
        .set(as('staffA'))
        .send({ fullName: '  María Gómez ', documentNumber: dotted, phone: '11 5555-0000' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        fullName: 'María Gómez',
        documentNumber: number,
        birthDate: null,
        phone: '11 5555-0000',
        email: null,
        curfewTime: null,
        trade: null,
        company: null,
        taxId: null,
      });
    });

    test('un DNI repetido en el barrio responde 409', async () => {
      const number = dni();
      await api().post(`${base()}/persons`).set(as('staffA')).send({ fullName: 'Uno', documentNumber: number }).expect(201);
      const again = await api().post(`${base()}/persons`).set(as('staffA')).send({ fullName: 'Dos', documentNumber: number });
      expect(again.status).toBe(409);
    });

    test('un DNI demasiado corto responde 400', async () => {
      const res = await api().post(`${base()}/persons`).set(as('staffA')).send({ fullName: 'Corto', documentNumber: '12' });
      expect(res.status).toBe(400);
    });

    test('se puede crear una persona sin DNI', async () => {
      const res = await api().post(`${base()}/persons`).set(as('staffA')).send({ fullName: 'Sin Documento' });
      expect(res.status).toBe(201);
      expect(res.body.documentNumber).toBeNull();
    });

    test('la búsqueda encuentra por parte del nombre sin distinguir mayúsculas', async () => {
      const marker = unique('Zunilda');
      await api().post(`${base()}/persons`).set(as('staffA')).send({ fullName: `${marker} Pérez` }).expect(201);
      const res = await api().get(`${base()}/persons`).query({ search: marker.toLowerCase() }).set(as('guardA'));
      expect(res.status).toBe(200);
      expect(res.body.map((p: { fullName: string }) => p.fullName)).toEqual([`${marker} Pérez`]);
    });

    test('la búsqueda encuentra por DNI escrito con puntos', async () => {
      const number = dni();
      await api().post(`${base()}/persons`).set(as('staffA')).send({ fullName: 'Por Documento', documentNumber: number }).expect(201);
      const dotted = `${number.slice(0, 2)}.${number.slice(2, 5)}.${number.slice(5)}`;
      const res = await api().get(`${base()}/persons`).query({ search: dotted }).set(as('staffA'));
      expect(res.body.map((p: { documentNumber: string }) => p.documentNumber)).toEqual([number]);
    });

    test('la búsqueda indica en qué UF figura cada persona y con qué vínculo', async () => {
      const marker = unique('Vinculada');
      const code = unique('L');
      const lotId = await newLot(code);
      const person = await api().post(`${base()}/persons`).set(as('staffA')).send({ fullName: marker }).expect(201);
      await api()
        .post(`${base()}/lots/${lotId}/residents`)
        .set(as('staffA'))
        .send({ personId: person.body.id, kind: 'cohabitant' })
        .expect(201);
      const res = await api().get(`${base()}/persons`).query({ search: marker }).set(as('staffA'));
      expect(res.body).toEqual([{ ...person.body, lots: [{ lotId, code, kind: 'cohabitant' }] }]);
    });

    test('una persona sin UF aparece en la búsqueda con la lista de UF vacía', async () => {
      const marker = unique('Suelta');
      await api().post(`${base()}/persons`).set(as('staffA')).send({ fullName: marker }).expect(201);
      const res = await api().get(`${base()}/persons`).query({ search: marker }).set(as('staffA'));
      expect(res.body[0].lots).toEqual([]);
    });

    test('la búsqueda no devuelve personas de otro barrio', async () => {
      const marker = unique('Ajena');
      await api().post(`${base(barrioB)}/persons`).set(as('staffB')).send({ fullName: marker }).expect(201);
      const res = await api().get(`${base()}/persons`).query({ search: marker }).set(as('staffA'));
      expect(res.body).toEqual([]);
    });
  });

  describe('vínculos con la UF', () => {
    test('vincular a un propietario lo muestra en la ficha de la UF', async () => {
      const lotId = await newLot();
      const personId = await newPerson();
      const link = await api().post(`${base()}/lots/${lotId}/residents`).set(as('staffA')).send({ personId, kind: 'owner' });
      expect(link.status).toBe(201);

      const detail = await api().get(`${base()}/lots/${lotId}`).set(as('staffA'));
      expect(detail.status).toBe(200);
      expect(detail.body.residents).toEqual([
        {
          linkId: link.body.linkId,
          personId,
          fullName: 'Persona de Prueba',
          documentNumber: expect.any(String),
          email: null,
          phone: null,
          kind: 'owner',
          curfewTime: null,
          validFrom: null,
          validUntil: null,
          current: true,
          householdLinkId: null,
          householdOf: null,
          portal: { eligible: true, state: 'none', userId: null },
        },
      ]);
      expect(detail.body.vehicles).toEqual([]);
      expect(detail.body.pets).toEqual([]);
    });

    test('un inquilino sin fecha de fin responde 400', async () => {
      const lotId = await newLot();
      const personId = await newPerson();
      const res = await api().post(`${base()}/lots/${lotId}/residents`).set(as('staffA')).send({ personId, kind: 'tenant' });
      expect(res.status).toBe(400);
    });

    test('un inquilino con fechas queda vinculado con su vencimiento', async () => {
      const lotId = await newLot();
      const personId = await newPerson();
      const res = await api()
        .post(`${base()}/lots/${lotId}/residents`)
        .set(as('staffA'))
        .send({ personId, kind: 'tenant', validFrom: '2027-01-01', validUntil: '2027-12-31' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ kind: 'tenant', validFrom: '2027-01-01', validUntil: '2027-12-31' });
    });

    test('una fecha de fin anterior a la de inicio responde 400', async () => {
      const lotId = await newLot();
      const personId = await newPerson();
      const res = await api()
        .post(`${base()}/lots/${lotId}/residents`)
        .set(as('staffA'))
        .send({ personId, kind: 'tenant', validFrom: '2027-06-01', validUntil: '2027-01-01' });
      expect(res.status).toBe(400);
    });

    test('vincular a una persona de otro barrio responde 404', async () => {
      const lotId = await newLot();
      const personOfB = await newPerson(barrioB, 'staffB');
      const res = await api()
        .post(`${base()}/lots/${lotId}/residents`)
        .set(as('staffA'))
        .send({ personId: personOfB, kind: 'owner' });
      expect(res.status).toBe(404);
    });

    test('repetir el mismo vínculo responde 409', async () => {
      const lotId = await newLot();
      const personId = await newPerson();
      await api().post(`${base()}/lots/${lotId}/residents`).set(as('staffA')).send({ personId, kind: 'cohabitant' }).expect(201);
      const again = await api().post(`${base()}/lots/${lotId}/residents`).set(as('staffA')).send({ personId, kind: 'cohabitant' });
      expect(again.status).toBe(409);
    });

    test('quitar un vínculo lo saca de la ficha de la UF', async () => {
      const lotId = await newLot();
      const personId = await newPerson();
      const link = await api().post(`${base()}/lots/${lotId}/residents`).set(as('staffA')).send({ personId, kind: 'owner' });
      const removed = await api().delete(`${base()}/lots/${lotId}/residents/${link.body.linkId}`).set(as('staffA'));
      expect(removed.status).toBe(204);
      const detail = await api().get(`${base()}/lots/${lotId}`).set(as('staffA'));
      expect(detail.body.residents).toEqual([]);
    });

    test('quitar un vínculo por la ruta de otra UF responde 404 y no lo borra', async () => {
      const lotId = await newLot();
      const otherLot = await newLot();
      const personId = await newPerson();
      const link = await api().post(`${base()}/lots/${lotId}/residents`).set(as('staffA')).send({ personId, kind: 'owner' });
      const res = await api().delete(`${base()}/lots/${otherLot}/residents/${link.body.linkId}`).set(as('staffA'));
      expect(res.status).toBe(404);
      const detail = await api().get(`${base()}/lots/${lotId}`).set(as('staffA'));
      expect(detail.body.residents).toHaveLength(1);
    });

    test('la lista de UF dice quién es el titular hoy: el inquilino si está alquilada, si no el propietario', async () => {
      const person = async (fullName: string, phone: string) =>
        (
          await api()
            .post(`${base()}/persons`)
            .set(as('staffA'))
            .send({ fullName, documentNumber: dni(), phone })
            .expect(201)
        ).body.id as string;
      const owned = await newLot();
      const rented = await newLot();
      const owner = await person('Olga Dueña', '11 5555-0001');
      await api().post(`${base()}/lots/${owned}/residents`).set(as('staffA')).send({ personId: owner, kind: 'owner' }).expect(201);
      await api().post(`${base()}/lots/${rented}/residents`).set(as('staffA')).send({ personId: owner, kind: 'owner' }).expect(201);
      const tenant = await person('Iván Inquilino', '11 5555-0002');
      await api()
        .post(`${base()}/lots/${rented}/residents`)
        .set(as('staffA'))
        .send({ personId: tenant, kind: 'tenant', validUntil: '2099-12-31' })
        .expect(201);
      const list = await api().get(`${base()}/lots`).set(as('staffA'));
      const holder = (id: string) => list.body.find((l: { id: string }) => l.id === id).holder;
      expect(holder(owned)).toEqual({ fullName: 'Olga Dueña', phone: '11 5555-0001' });
      expect(holder(rented)).toEqual({ fullName: 'Iván Inquilino', phone: '11 5555-0002' });
    });

    test('la lista de UF cuenta los residentes de cada UF', async () => {
      const lotId = await newLot();
      for (const kind of ['owner', 'cohabitant']) {
        const personId = await newPerson();
        await api().post(`${base()}/lots/${lotId}/residents`).set(as('staffA')).send({ personId, kind }).expect(201);
      }
      const list = await api().get(`${base()}/lots`).set(as('staffA'));
      expect(list.body.find((l: { id: string }) => l.id === lotId).residentCount).toBe(2);
    });
  });

  describe('vehículos y mascotas', () => {
    test('la patente se guarda en mayúsculas y sin espacios, y aparece en la ficha de la UF', async () => {
      const lotId = await newLot();
      const p = plate();
      const spaced = `${p.slice(0, 2).toLowerCase()} ${p.slice(2, 5)} ${p.slice(5).toLowerCase()}`;
      const res = await api()
        .post(`${base()}/vehicles`)
        .set(as('staffA'))
        .send({ plate: spaced, lotId, brand: 'Toyota', model: 'Hilux', color: 'Gris' });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ id: expect.any(String), plate: p, brand: 'Toyota', model: 'Hilux', color: 'Gris' });
      const detail = await api().get(`${base()}/lots/${lotId}`).set(as('staffA'));
      expect(detail.body.vehicles).toEqual([res.body]);
    });

    test('un vehículo sin UF ni persona responde 400', async () => {
      const res = await api().post(`${base()}/vehicles`).set(as('staffA')).send({ plate: plate() });
      expect(res.status).toBe(400);
    });

    test('una patente repetida en el barrio responde 409', async () => {
      const lotId = await newLot();
      const p = plate();
      await api().post(`${base()}/vehicles`).set(as('staffA')).send({ plate: p, lotId }).expect(201);
      const again = await api().post(`${base()}/vehicles`).set(as('staffA')).send({ plate: p, lotId });
      expect(again.status).toBe(409);
    });

    test('una patente con caracteres inválidos responde 400', async () => {
      const lotId = await newLot();
      const res = await api().post(`${base()}/vehicles`).set(as('staffA')).send({ plate: 'AB#12', lotId });
      expect(res.status).toBe(400);
    });

    test('un vehículo asociado a una UF de otro barrio responde 404', async () => {
      const lotOfB = (await api().post(`${base(barrioB)}/lots`).set(as('staffB')).send({ code: unique('B') }).expect(201)).body.id;
      const res = await api().post(`${base()}/vehicles`).set(as('staffA')).send({ plate: plate(), lotId: lotOfB });
      expect(res.status).toBe(404);
    });

    test('una mascota registrada aparece en la ficha de la UF', async () => {
      const lotId = await newLot();
      const res = await api().post(`${base()}/lots/${lotId}/pets`).set(as('staffA')).send({ name: 'Toby', species: 'Perro' });
      expect(res.status).toBe(201);
      const detail = await api().get(`${base()}/lots/${lotId}`).set(as('staffA'));
      expect(detail.body.pets).toEqual([{ id: res.body.id, name: 'Toby', species: 'Perro', notes: null }]);
    });
  });
});
