import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createGate, createTestApp, createUser, login, unique } from './helpers';

/**
 * Corregir y dar de baja lo que ya está en el padrón: personas, vínculos con la UF, vehículos
 * y mascotas. Lo que la guardia ya registró no cambia: cada movimiento guarda su propia copia.
 */
describe('editar y dar de baja en el padrón', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const base = (barrio = barrioA) => `/communities/${barrio}`;
  let seq = 0;
  /** DNI de 8 dígitos distinto en cada llamada. */
  const dni = () => String(50_000_000 + ((Date.now() + seq++ * 7919) % 9_000_000)).slice(0, 8);
  /** Patente con formato actual, distinta en cada llamada. */
  const plate = () => {
    const n = seq++;
    const letters = (v: number) => String.fromCharCode(65 + (v % 26)) + String.fromCharCode(65 + (Math.floor(v / 26) % 26));
    return `${letters(Date.now() % 676)}${String(100 + (n % 900))}${letters(Math.floor(Date.now() / 676) % 676)}`;
  };

  const newLot = async (barrio = barrioA, who = 'staffA') =>
    (await api().post(`${base(barrio)}/lots`).set(as(who)).send({ code: unique('L') }).expect(201)).body.id as string;
  const newPerson = async (extra: Record<string, unknown> = {}, barrio = barrioA, who = 'staffA') =>
    (
      await api()
        .post(`${base(barrio)}/persons`)
        .set(as(who))
        .send({ fullName: 'Ana Gomes', documentNumber: dni(), phone: '11 5555-1212', email: 'ana@example.com', birthDate: '1980-05-17', ...extra })
        .expect(201)
    ).body as { id: string; fullName: string; documentNumber: string };
  const link = async (lotId: string, personId: string, extra: Record<string, unknown> = {}) =>
    (await api().post(`${base()}/lots/${lotId}/residents`).set(as('staffA')).send({ personId, kind: 'owner', ...extra }).expect(201))
      .body as { linkId: string };
  const newVehicle = async (body: Record<string, unknown>) =>
    (await api().post(`${base()}/vehicles`).set(as('staffA')).send({ plate: plate(), ...body }).expect(201)).body as {
      id: string;
      plate: string;
    };
  const newPet = async (lotId: string) =>
    (await api().post(`${base()}/lots/${lotId}/pets`).set(as('staffA')).send({ name: 'Toby', species: 'Perro' }).expect(201)).body as {
      id: string;
    };
  const person = (id: string, who = 'staffA', barrio = barrioA) => api().get(`${base(barrio)}/persons/${id}`).set(as(who));
  const patchPerson = (id: string, body: unknown, who = 'staffA', barrio = barrioA) =>
    api().patch(`${base(barrio)}/persons/${id}`).set(as(who)).send(body as object);
  const lot = async (id: string) =>
    (await api().get(`${base()}/lots/${id}`).set(as('staffA')).expect(200)).body as {
      residents: { linkId: string; personId: string; validFrom: string | null; validUntil: string | null }[];
      vehicles: { id: string; plate: string; color: string | null }[];
      pets: { id: string; name: string; notes: string | null }[];
    };
  const audit = async (action: string, entityId: string) =>
    db.withCommunity(barrioA, async (tx) => {
      const { rows } = await tx.query<{ actor_user_id: string; entity: string; detail: Record<string, unknown> }>(
        'select actor_user_id, entity, detail from audit_log where action = $1 and entity_id = $2 order by id',
        [action, entityId],
      );
      return rows;
    });

  /** Deja a la guardia con un turno abierto, una sola vez, para registrar movimientos. */
  let onDuty = false;
  const guardOnDuty = async () => {
    if (onDuty) return;
    const gateId = await createGate(db, barrioA, unique('Acceso'));
    const post = await api().post(`${base()}/gates/${gateId}/posts`).set(as('adminA')).send({ name: 'Puesto 1' }).expect(201);
    await api().post(`${base()}/shifts`).set(as('guardA')).send({ guardPostId: post.body.id }).expect(201);
    onDuty = true;
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    barrioA = await createCommunity(db);
    barrioB = await createCommunity(db);
    Object.assign(users, {
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      staffB: await createUser(db, { role: 'community_staff', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('ver una persona', () => {
    test('trae todos sus datos, sus UF y si tiene cuenta', async () => {
      const ana = await newPerson();
      const lotId = await newLot();
      await link(lotId, ana.id);
      const res = await person(ana.id);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: ana.id,
        fullName: 'Ana Gomes',
        documentNumber: ana.documentNumber,
        birthDate: '1980-05-17',
        phone: '11 5555-1212',
        email: 'ana@example.com',
        curfewTime: null,
        trade: null,
        company: null,
        taxId: null,
        insuranceUntil: null,
        papers: { backgroundCheckOn: null, driverLicenseUntil: null, monotributoUntil: null },
        behavior: null,
        photo: null,
        faceTerminals: { loaded: 0, total: 0 },
        lots: [{ lotId, code: expect.any(String), kind: 'owner' }],
        hasAccount: false,
        mergedInto: null,
      });
    });

    test('la guardia la puede ver; un residente, no', async () => {
      const ana = await newPerson();
      expect((await person(ana.id, 'guardA')).status).toBe(200);
      expect((await person(ana.id, 'ownerA')).status).toBe(403);
    });

    test('una persona de otro barrio no existe', async () => {
      const other = await newPerson({}, barrioB, 'staffB');
      const res = await person(other.id);
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('La persona no existe en este barrio');
      expect((await person(other.id, 'staffA', barrioB)).status).toBe(403);
    });
  });

  describe('corregir los datos de una persona', () => {
    test('cambia lo que se manda y deja el resto como estaba', async () => {
      const ana = await newPerson();
      const res = await patchPerson(ana.id, { fullName: '  Ana Gómez ', phone: '11 4444-0000' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        id: ana.id,
        fullName: 'Ana Gómez',
        documentNumber: ana.documentNumber,
        birthDate: '1980-05-17',
        phone: '11 4444-0000',
        email: 'ana@example.com',
        curfewTime: null,
        trade: null,
        company: null,
        taxId: null,
      });
      expect((await person(ana.id)).body).toMatchObject(res.body);
    });

    test('un dato se borra mandándolo vacío o nulo', async () => {
      const ana = await newPerson();
      const res = await patchPerson(ana.id, { phone: '', email: null, birthDate: null, documentNumber: null });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ fullName: 'Ana Gomes', phone: null, email: null, birthDate: null, documentNumber: null });
    });

    test('el documento se guarda sin puntos ni espacios, como en el alta', async () => {
      const ana = await newPerson();
      const fresh = dni();
      const res = await patchPerson(ana.id, { documentNumber: `${fresh.slice(0, 2)}.${fresh.slice(2, 5)}.${fresh.slice(5)}` });
      expect(res.body.documentNumber).toBe(fresh);
    });

    test('un documento que ya tiene otra persona del barrio responde 409 y no cambia nada', async () => {
      const ana = await newPerson();
      const beto = await newPerson({ fullName: 'Beto Ruiz' });
      const res = await patchPerson(beto.id, { fullName: 'Otro Nombre', documentNumber: ana.documentNumber });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ya existe una persona con ese documento en el barrio');
      expect((await person(beto.id)).body).toMatchObject({ fullName: 'Beto Ruiz', documentNumber: beto.documentNumber });
    });

    test('el mismo documento puede estar en otro barrio', async () => {
      const ana = await newPerson();
      const other = await newPerson({}, barrioB, 'staffB');
      const res = await patchPerson(other.id, { documentNumber: ana.documentNumber }, 'staffB', barrioB);
      expect(res.status).toBe(200);
    });

    test.each([
      ['sin ningún dato para cambiar', {}],
      ['con un campo que no existe', { fullName: 'Ana', userId: '2b1e0e0c-7c64-4e0c-9a3b-0d6b3f6f0a11' }],
      ['con el nombre vacío', { fullName: '   ' }],
      ['con el nombre nulo', { fullName: null }],
      ['con un documento inválido', { documentNumber: '12' }],
      ['con una fecha que no es fecha', { birthDate: '17/05/1980' }],
      ['con un correo que no es correo', { email: 'ana arroba example' }],
    ])('rechaza el cambio %s', async (_what, body) => {
      const ana = await newPerson();
      const res = await patchPerson(ana.id, body);
      expect(res.status).toBe(400);
      expect((await person(ana.id)).body).toMatchObject({ fullName: 'Ana Gomes', phone: '11 5555-1212' });
    });

    test('una persona de otro barrio no existe, y nadie edita fuera de su barrio', async () => {
      const other = await newPerson({}, barrioB, 'staffB');
      const res = await patchPerson(other.id, { fullName: 'Intruso' });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('La persona no existe en este barrio');
      expect((await patchPerson(other.id, { fullName: 'Intruso' }, 'staffA', barrioB)).status).toBe(403);
      expect((await person(other.id, 'staffB', barrioB)).body.fullName).toBe('Ana Gomes');
    });

    test.each(['guardA', 'ownerA'])('%s no puede editar', async (who) => {
      const ana = await newPerson();
      expect((await patchPerson(ana.id, { fullName: 'Cambio' }, who)).status).toBe(403);
      expect((await person(ana.id)).body.fullName).toBe('Ana Gomes');
    });

    test('la auditoría guarda qué datos cambiaron, sin sus valores', async () => {
      const ana = await newPerson();
      await patchPerson(ana.id, { fullName: 'Ana Gómez', phone: '11 4444-0000' }).expect(200);
      expect(await audit('person.update', ana.id)).toEqual([
        { actor_user_id: users.staffA.id, entity: 'person', detail: { fields: ['fullName', 'phone'] } },
      ]);
    });

    test('lo que la guardia ya registró conserva el nombre de ese momento', async () => {
      const ana = await newPerson();
      const lotId = await newLot();
      await link(lotId, ana.id);
      await guardOnDuty();
      const exit = await api().post(`${base()}/movements/exits`).set(as('guardA')).send({ personId: ana.id, lotId }).expect(201);

      await patchPerson(ana.id, { fullName: 'Ana Gómez de Ruiz' }).expect(200);
      const list = await api().get(`${base()}/movements`).set(as('adminA')).expect(200);
      const stored = (list.body.movements as { id: string; fullName: string }[]).find((m) => m.id === exit.body.id);
      expect(stored?.fullName).toBe('Ana Gomes');
    });
  });

  describe('dar de baja a una persona', () => {
    const remove = (id: string, who = 'staffA', barrio = barrioA) => api().delete(`${base(barrio)}/persons/${id}`).set(as(who));

    test('borra a una persona cargada por error, con sus vínculos', async () => {
      const ana = await newPerson();
      const lotId = await newLot();
      await link(lotId, ana.id);
      const res = await remove(ana.id);
      expect(res.status).toBe(204);
      expect((await person(ana.id)).status).toBe(404);
      expect((await lot(lotId)).residents).toEqual([]);
      expect(await audit('person.delete', ana.id)).toEqual([
        { actor_user_id: users.staffA.id, entity: 'person', detail: { fullName: 'Ana Gomes', links: 1, vehicles: 0 } },
      ]);
    });

    test('su documento queda libre para volver a cargarla bien', async () => {
      const ana = await newPerson();
      await remove(ana.id).expect(204);
      const again = await api().post(`${base()}/persons`).set(as('staffA')).send({ fullName: 'Ana Gómez', documentNumber: ana.documentNumber });
      expect(again.status).toBe(201);
    });

    test('un vehículo que también es de la UF queda en la UF; el que era solo suyo se va con ella', async () => {
      const ana = await newPerson();
      const lotId = await newLot();
      await link(lotId, ana.id);
      const shared = await newVehicle({ lotId, personId: ana.id });
      const own = await newVehicle({ personId: ana.id });
      await remove(ana.id).expect(204);
      expect((await lot(lotId)).vehicles.map((v) => v.id)).toEqual([shared.id]);
      // La patente del que era solo suyo quedó libre.
      await api().post(`${base()}/vehicles`).set(as('staffA')).send({ plate: own.plate, lotId }).expect(201);
      expect((await audit('person.delete', ana.id))[0].detail).toMatchObject({ vehicles: 1 });
    });

    test('no borra a quien tiene movimientos registrados: la historia no se toca', async () => {
      const ana = await newPerson();
      const lotId = await newLot();
      await link(lotId, ana.id);
      await guardOnDuty();
      await api().post(`${base()}/movements/exits`).set(as('guardA')).send({ personId: ana.id, lotId }).expect(201);
      const res = await remove(ana.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        'Esa persona tiene movimientos, consultas o invitaciones registradas y no se puede borrar. Para que deje de figurar, quitala de sus UF.',
      );
      expect((await person(ana.id)).status).toBe(200);
      expect((await lot(lotId)).residents).toHaveLength(1);
    });

    test('no borra a quien tiene cuenta del portal', async () => {
      const ana = await newPerson();
      await db.withCommunity(barrioA, (tx) => tx.query('update persons set user_id = $2 where id = $1', [ana.id, users.ownerA.id]));
      expect((await person(ana.id)).body.hasAccount).toBe(true);
      const res = await remove(ana.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa persona tiene una cuenta del portal. Quitale primero el acceso desde Usuarios.');
      expect((await person(ana.id)).status).toBe(200);
    });

    test('una persona de otro barrio no existe, y la guardia no puede borrar', async () => {
      const other = await newPerson({}, barrioB, 'staffB');
      expect((await remove(other.id)).status).toBe(404);
      expect((await remove(other.id, 'staffA', barrioB)).status).toBe(403);
      const ana = await newPerson();
      expect((await remove(ana.id, 'guardA')).status).toBe(403);
      expect((await person(ana.id)).status).toBe(200);
      expect((await person(other.id, 'staffB', barrioB)).status).toBe(200);
    });
  });

  describe('cambiar las fechas de un vínculo con la UF', () => {
    const patchLink = (lotId: string, linkId: string, body: unknown, who = 'staffA') =>
      api().patch(`${base()}/lots/${lotId}/residents/${linkId}`).set(as(who)).send(body as object);

    test('renueva el alquiler de un inquilino', async () => {
      const ana = await newPerson();
      const lotId = await newLot();
      const { linkId } = await link(lotId, ana.id, { kind: 'tenant', validFrom: '2026-01-01', validUntil: '2026-12-31' });
      const res = await patchLink(lotId, linkId, { validUntil: '2027-12-31' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ linkId, personId: ana.id, kind: 'tenant', validFrom: '2026-01-01', validUntil: '2027-12-31' });
      expect((await lot(lotId)).residents[0]).toMatchObject({ validFrom: '2026-01-01', validUntil: '2027-12-31' });
      expect(await audit('resident.update', lotId)).toEqual([
        {
          actor_user_id: users.staffA.id,
          entity: 'lot',
          detail: { personId: ana.id, kind: 'tenant', validFrom: '2026-01-01', validUntil: '2027-12-31' },
        },
      ]);
    });

    test('a un propietario se le puede sacar la fecha de fin', async () => {
      const ana = await newPerson();
      const lotId = await newLot();
      const { linkId } = await link(lotId, ana.id, { validUntil: '2026-12-31' });
      const res = await patchLink(lotId, linkId, { validUntil: null });
      expect(res.body).toMatchObject({ validUntil: null });
    });

    test.each([
      ['un inquilino sin fecha de fin', { validUntil: null }, 'Un inquilino necesita fecha de fin del alquiler'],
      ['un fin anterior al inicio', { validUntil: '2025-12-31' }, 'La fecha de fin no puede ser anterior a la de inicio'],
      ['sin ninguna fecha', {}, undefined],
      ['el tipo de vínculo', { kind: 'owner' }, undefined],
    ])('rechaza %s', async (_what, body, message) => {
      const ana = await newPerson();
      const lotId = await newLot();
      const { linkId } = await link(lotId, ana.id, { kind: 'tenant', validFrom: '2026-01-01', validUntil: '2026-12-31' });
      const res = await patchLink(lotId, linkId, body);
      expect(res.status).toBe(400);
      if (message) expect(res.body.errors[0].message).toBe(message);
      expect((await lot(lotId)).residents[0]).toMatchObject({ validFrom: '2026-01-01', validUntil: '2026-12-31' });
    });

    test('un vínculo de otra UF no existe, y la guardia no puede cambiarlo', async () => {
      const ana = await newPerson();
      const lotId = await newLot();
      const otherLot = await newLot();
      const { linkId } = await link(lotId, ana.id);
      const res = await patchLink(otherLot, linkId, { validUntil: '2027-12-31' });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Ese vínculo no existe en esta UF');
      expect((await patchLink(lotId, linkId, { validUntil: '2027-12-31' }, 'guardA')).status).toBe(403);
    });
  });

  describe('vehículos', () => {
    const patchVehicle = (id: string, body: unknown, who = 'staffA', barrio = barrioA) =>
      api().patch(`${base(barrio)}/vehicles/${id}`).set(as(who)).send(body as object);
    const removeVehicle = (id: string, who = 'staffA', barrio = barrioA) => api().delete(`${base(barrio)}/vehicles/${id}`).set(as(who));

    test('corrige la patente y el color, y deja el resto', async () => {
      const lotId = await newLot();
      const car = await newVehicle({ lotId, brand: 'Toyota', model: 'Corolla', color: 'Gris' });
      const fresh = plate();
      const res = await patchVehicle(car.id, { plate: `${fresh.slice(0, 2)} ${fresh.slice(2, 5)}-${fresh.slice(5)}`.toLowerCase(), color: 'Blanco' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: car.id, plate: fresh, brand: 'Toyota', model: 'Corolla', color: 'Blanco' });
      expect((await lot(lotId)).vehicles).toEqual([res.body]);
      expect(await audit('vehicle.update', car.id)).toEqual([
        { actor_user_id: users.staffA.id, entity: 'vehicle', detail: { plate: fresh, fields: ['plate', 'color'] } },
      ]);
    });

    test('una patente que ya tiene otro vehículo del barrio responde 409', async () => {
      const lotId = await newLot();
      const one = await newVehicle({ lotId });
      const two = await newVehicle({ lotId });
      const res = await patchVehicle(two.id, { plate: one.plate });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa patente ya está registrada en el barrio');
    });

    test.each([
      ['sin ningún dato', {}],
      ['con una patente inválida', { plate: 'A1' }],
      ['queriendo pasarlo a otra UF', { lotId: '2b1e0e0c-7c64-4e0c-9a3b-0d6b3f6f0a11' }],
    ])('rechaza el cambio %s', async (_what, body) => {
      const car = await newVehicle({ lotId: await newLot() });
      expect((await patchVehicle(car.id, body)).status).toBe(400);
    });

    test('quita un vehículo y su patente queda libre', async () => {
      const lotId = await newLot();
      const car = await newVehicle({ lotId });
      expect((await removeVehicle(car.id)).status).toBe(204);
      expect((await lot(lotId)).vehicles).toEqual([]);
      expect((await removeVehicle(car.id)).status).toBe(404);
      await api().post(`${base()}/vehicles`).set(as('staffA')).send({ plate: car.plate, lotId }).expect(201);
      expect(await audit('vehicle.delete', car.id)).toEqual([
        { actor_user_id: users.staffA.id, entity: 'vehicle', detail: { plate: car.plate } },
      ]);
    });

    test('un vehículo de otro barrio no existe, y la guardia no puede tocarlo', async () => {
      const car = await newVehicle({ lotId: await newLot() });
      for (const call of [patchVehicle(car.id, { color: 'Rojo' }, 'staffB', barrioB), removeVehicle(car.id, 'staffB', barrioB)]) {
        const res = await call;
        expect(res.status).toBe(404);
        expect(res.body.message).toBe('El vehículo no existe en este barrio');
      }
      expect((await patchVehicle(car.id, { color: 'Rojo' }, 'guardA')).status).toBe(403);
      expect((await removeVehicle(car.id, 'guardA')).status).toBe(403);
    });
  });

  describe('mascotas', () => {
    const patchPet = (lotId: string, id: string, body: unknown, who = 'staffA') =>
      api().patch(`${base()}/lots/${lotId}/pets/${id}`).set(as(who)).send(body as object);
    const removePet = (lotId: string, id: string, who = 'staffA') => api().delete(`${base()}/lots/${lotId}/pets/${id}`).set(as(who));

    test('corrige el nombre y suma una nota', async () => {
      const lotId = await newLot();
      const pet = await newPet(lotId);
      const res = await patchPet(lotId, pet.id, { name: 'Tobías', notes: 'Ladra a las motos' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: pet.id, name: 'Tobías', species: 'Perro', notes: 'Ladra a las motos' });
      expect((await lot(lotId)).pets).toEqual([res.body]);
      expect(await audit('pet.update', lotId)).toEqual([
        { actor_user_id: users.staffA.id, entity: 'lot', detail: { name: 'Tobías', fields: ['name', 'notes'] } },
      ]);
    });

    test.each([
      ['sin ningún dato', {}],
      ['con el nombre vacío', { name: ' ' }],
    ])('rechaza el cambio %s', async (_what, body) => {
      const lotId = await newLot();
      const pet = await newPet(lotId);
      expect((await patchPet(lotId, pet.id, body)).status).toBe(400);
    });

    test('quita una mascota', async () => {
      const lotId = await newLot();
      const pet = await newPet(lotId);
      expect((await removePet(lotId, pet.id)).status).toBe(204);
      expect((await lot(lotId)).pets).toEqual([]);
      expect((await removePet(lotId, pet.id)).status).toBe(404);
      expect(await audit('pet.delete', lotId)).toEqual([{ actor_user_id: users.staffA.id, entity: 'lot', detail: { name: 'Toby' } }]);
    });

    test('una mascota de otra UF no existe, y la guardia no puede tocarla', async () => {
      const lotId = await newLot();
      const otherLot = await newLot();
      const pet = await newPet(lotId);
      for (const call of [patchPet(otherLot, pet.id, { name: 'Otro' }), removePet(otherLot, pet.id)]) {
        const res = await call;
        expect(res.status).toBe(404);
        expect(res.body.message).toBe('Esa mascota no existe en esta UF');
      }
      expect((await patchPet(lotId, pet.id, { name: 'Otro' }, 'guardA')).status).toBe(403);
      expect((await removePet(lotId, pet.id, 'guardA')).status).toBe(403);
      expect((await lot(lotId)).pets[0].name).toBe('Toby');
    });
  });
});
