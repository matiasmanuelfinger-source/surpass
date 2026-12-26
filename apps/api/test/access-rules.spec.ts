import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { communityRules } from '../src/authorizations/authorization-data';
import { consultationLifetimeMinutes, consultationTimeout, requestState } from '../src/consultations/consultation-data';
import { eventState } from '../src/events/event-data';
import { Database } from '../src/db/database';
import { ruleSql, stayLimit } from '../src/platform/access-rules';
import { TestUser, appDatabase, createCommunity, createOrganization, createTestApp, createUser, login } from './helpers';

describe('reglas de acceso del barrio', () => {
  let app: INestApplication;
  let db: Database;
  let barrioA: string;
  let barrioB: string;
  const users: Record<string, TestUser> = {};
  const tokens: Record<string, string> = {};

  const api = () => request(app.getHttpServer());
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const path = (barrio = barrioA) => `/communities/${barrio}/access-rules`;
  const read = (who: string, barrio = barrioA) => api().get(path(barrio)).set(as(who));
  const save = (who: string, body: Record<string, unknown>, barrio = barrioA) => api().put(path(barrio)).set(as(who)).send(body);

  const FACTORY = {
    consultationTimeoutSeconds: 60,
    invitationMarginHours: 3,
    maxInvitationDays: 30,
    deliveryStayMinutes: 60,
    serviceStayMinutes: 240,
    consultationAnswerMinutes: 10,
    approvalValidMinutes: 30,
    eventEarlyEntryMinutes: 60,
    rejectionHours: 12,
    parcelHistoryDays: 30,
    insuranceNoticeDays: 15,
    movementPhotoDays: 3650,
  };
  const settingsOf = async (barrio: string) =>
    (await db.query<{ settings: Record<string, unknown> }>('select settings from communities where id = $1', [barrio])).rows[0].settings;
  const setSettings = (barrio: string, settings: Record<string, unknown>) =>
    db.query('update communities set settings = $2 where id = $1', [barrio, JSON.stringify(settings)]);
  const auditOf = async (barrio: string) =>
    db.withCommunity(barrio, async (tx) =>
      (
        await tx.query<{ actor_user_id: string; entity_id: string; detail: Record<string, unknown> }>(
          "select actor_user_id, entity_id, detail from audit_log where action = 'community.rules_update' order by id",
        )
      ).rows,
    );
  /** Un barrio nuevo con su administradora, para que una prueba no pise las reglas de otra. */
  const freshCommunity = async () => {
    const barrio = await createCommunity(db);
    const admin = await createUser(db, { role: 'community_admin', communityId: barrio });
    const token = await login(app, admin);
    const auth = { Authorization: `Bearer ${token}` };
    return {
      barrio,
      admin,
      read: () => api().get(path(barrio)).set(auth),
      save: (body: Record<string, unknown>) => api().put(path(barrio)).set(auth).send(body),
    };
  };

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    const organization = await createOrganization(db);
    barrioA = await createCommunity(db, { name: 'Barrio con Reglas', organizationId: organization });
    barrioB = await createCommunity(db);
    Object.assign(users, {
      superAdmin: await createUser(db, { role: 'super_admin' }),
      orgAdmin: await createUser(db, { role: 'org_admin', organizationId: organization }),
      adminA: await createUser(db, { role: 'community_admin', communityId: barrioA }),
      staffA: await createUser(db, { role: 'community_staff', communityId: barrioA }),
      chiefA: await createUser(db, { role: 'security_chief', communityId: barrioA }),
      guardA: await createUser(db, { role: 'guard', communityId: barrioA }),
      ownerA: await createUser(db, { role: 'owner', communityId: barrioA }),
      adminB: await createUser(db, { role: 'community_admin', communityId: barrioB }),
    });
    for (const [name, user] of Object.entries(users)) tokens[name] = await login(app, user);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  describe('leer', () => {
    test('un barrio sin reglas propias trabaja con las de fábrica, y sabe entre qué valores puede moverse', async () => {
      const res = await read('adminA');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        rules: FACTORY,
        factory: FACTORY,
        limits: {
          consultationTimeoutSeconds: { min: 15, max: 600 },
          invitationMarginHours: { min: 0, max: 12 },
          maxInvitationDays: { min: 1, max: 365 },
          deliveryStayMinutes: { min: 5, max: 1440 },
          serviceStayMinutes: { min: 15, max: 1440 },
          consultationAnswerMinutes: { min: 2, max: 60 },
          approvalValidMinutes: { min: 5, max: 240 },
          eventEarlyEntryMinutes: { min: 0, max: 240 },
          rejectionHours: { min: 1, max: 72 },
          parcelHistoryDays: { min: 7, max: 365 },
          insuranceNoticeDays: { min: 1, max: 90 },
          movementPhotoDays: { min: 30, max: 3650 },
        },
        curfew: { visit: null, delivery: null, service: null, provider: null, employee: null },
        requireInsurance: false,
      });
    });

    test('muestra lo que el barrio ya tiene configurado', async () => {
      const { barrio, read } = await freshCommunity();
      await setSettings(barrio, { consultationTimeoutSeconds: 20, maxInvitationDays: 5, stayLimits: { delivery: 25 } });
      expect((await read()).body.rules).toEqual({ ...FACTORY, consultationTimeoutSeconds: 20, maxInvitationDays: 5, deliveryStayMinutes: 25 });
    });

    test('un valor guardado fuera de rango o que no es un número entero se lee como el de fábrica', async () => {
      const { barrio, read } = await freshCommunity();
      await setSettings(barrio, {
        consultationTimeoutSeconds: 5,
        invitationMarginHours: 'tres',
        maxInvitationDays: 2.5,
        stayLimits: { delivery: 0, service: 99999 },
      });
      expect((await read()).body.rules).toEqual(FACTORY);
    });

    test.each(['adminA', 'orgAdmin', 'superAdmin'])('%s, que configura el barrio, las lee', async (who) => {
      expect((await read(who)).status).toBe(200);
    });

    test.each(['staffA', 'chiefA', 'guardA', 'ownerA', 'adminB'])('%s no las lee ni las cambia', async (who) => {
      expect((await read(who)).status).toBe(403);
      expect((await save(who, FACTORY)).status).toBe(403);
    });

    test('sin sesión no se leen ni se cambian', async () => {
      expect((await api().get(path())).status).toBe(401);
      expect((await api().put(path()).send(FACTORY)).status).toBe(401);
    });
  });

  describe('cambiar', () => {
    const CUSTOM = {
      consultationTimeoutSeconds: 90,
      invitationMarginHours: 1,
      maxInvitationDays: 15,
      deliveryStayMinutes: 45,
      serviceStayMinutes: 480,
      consultationAnswerMinutes: 20,
      approvalValidMinutes: 90,
      eventEarlyEntryMinutes: 15,
      rejectionHours: 6,
      parcelHistoryDays: 45,
      insuranceNoticeDays: 20,
      movementPhotoDays: 365,
    };

    test('la administración cambia las reglas y quedan guardadas', async () => {
      const { read, save } = await freshCommunity();
      const res = await save(CUSTOM);
      expect(res.status).toBe(200);
      expect(res.body.rules).toEqual(CUSTOM);
      expect((await read()).body.rules).toEqual(CUSTOM);
    });

    test('las reglas nuevas son las que usan la consulta, las invitaciones y las permanencias', async () => {
      const { barrio, save } = await freshCommunity();
      await save(CUSTOM);
      await db.withCommunity(barrio, async (tx) => {
        expect(await consultationTimeout(tx, barrio)).toBe(90);
        expect(await communityRules(tx, barrio)).toEqual({ marginHours: 1, maxRangeDays: 15 });
        expect(await stayLimit(tx, barrio, 'delivery')).toBe(45);
        expect(await stayLimit(tx, barrio, 'service')).toBe(480);
        expect(await consultationLifetimeMinutes(tx, barrio)).toBe(20);
        const { rows } = await tx.query<{ approval: number; early: number }>(
          `select ${ruleSql('approvalValidMinutes', '$1::uuid')} as approval, ${ruleSql('eventEarlyEntryMinutes', '$1::uuid')} as early`,
          [barrio],
        );
        expect(rows[0]).toEqual({ approval: 90, early: 15 });
      });
    });

    test('cuánto dura un rechazo, cuánto ve el vecino sus paquetes y cuándo avisa un seguro se leen como los eligió el barrio', async () => {
      const { barrio, save } = await freshCommunity();
      await save({ ...FACTORY, rejectionHours: 2, parcelHistoryDays: 60, insuranceNoticeDays: 30 }).expect(200);
      await db.withCommunity(barrio, async (tx) => {
        const { rows } = await tx.query<{ rejection: number; parcels: number; insurance: number }>(
          `select ${ruleSql('rejectionHours', '$1::uuid')} as rejection, ${ruleSql('parcelHistoryDays', '$1::uuid')} as parcels,
                  ${ruleSql('insuranceNoticeDays', '$1::uuid')} as insurance`,
          [barrio],
        );
        expect(rows[0]).toEqual({ rejection: 2, parcels: 60, insurance: 30 });
      });
    });

    test('un evento abre a sus invitados lo que dice el barrio antes de empezar', async () => {
      const { barrio, save } = await freshCommunity();
      const stateIn = async (minutesToStart: number) =>
        db.withCommunity(barrio, async (tx) => {
          const { rows } = await tx.query<{ state: string }>(
            `select ${eventState('e')} as state
               from (select $1::uuid as community_id, null::timestamptz as cancelled_at,
                            now() + make_interval(mins => $2) as starts_at, now() + interval '5 hours' as ends_at) e`,
            [barrio, minutesToStart],
          );
          return rows[0].state;
        });
      expect(await stateIn(30)).toBe('open');
      await save({ ...FACTORY, eventEarlyEntryMinutes: 15 });
      expect(await stateIn(30)).toBe('upcoming');
      expect(await stateIn(10)).toBe('open');
    });

    test('una aprobación sirve los minutos que dice el barrio', () => {
      const approved = { outcome: 'approved', used: false, cancelled: false, untilExpiry: 0 } as const;
      expect(requestState({ ...approved, answeredAgo: 40 * 60, approvalSeconds: 30 * 60 } as never)).toBe('expired');
      expect(requestState({ ...approved, answeredAgo: 40 * 60, approvalSeconds: 90 * 60 } as never)).toBe('approved');
    });

    test('un valor guardado a mano fuera de rango vale lo de fábrica también en la base', async () => {
      const { barrio } = await freshCommunity();
      await setSettings(barrio, { approvalValidMinutes: 1000, eventEarlyEntryMinutes: 'mucho' });
      const { rows } = await db.query<{ approval: number; early: number }>(
        `select ${ruleSql('approvalValidMinutes', '$1::uuid')} as approval, ${ruleSql('eventEarlyEntryMinutes', '$1::uuid')} as early`,
        [barrio],
      );
      expect(rows[0]).toEqual({ approval: 30, early: 60 });
    });

    test('un margen de cero horas es válido: la invitación vale solo en su día', async () => {
      const { barrio, save } = await freshCommunity();
      expect((await save({ ...FACTORY, invitationMarginHours: 0 })).body.rules.invitationMarginHours).toBe(0);
      await db.withCommunity(barrio, async (tx) => {
        expect((await communityRules(tx, barrio)).marginHours).toBe(0);
      });
    });

    test('cambiar las reglas no toca otros ajustes del barrio ni los de otro barrio', async () => {
      const { barrio, save } = await freshCommunity();
      await setSettings(barrio, { otroAjuste: 'se queda', stayLimits: { delivery: 30, otro: 7 } });
      const before = await settingsOf(barrioB);
      await save(CUSTOM);
      expect(await settingsOf(barrio)).toEqual({
        otroAjuste: 'se queda',
        consultationTimeoutSeconds: 90,
        invitationMarginHours: 1,
        maxInvitationDays: 15,
        consultationAnswerMinutes: 20,
        approvalValidMinutes: 90,
        eventEarlyEntryMinutes: 15,
        rejectionHours: 6,
        parcelHistoryDays: 45,
        insuranceNoticeDays: 20,
        movementPhotoDays: 365,
        stayLimits: { delivery: 45, service: 480, otro: 7 },
        curfew: { visit: null, delivery: null, service: null, provider: null, employee: null },
        requireInsurance: false,
      });
      expect(await settingsOf(barrioB)).toEqual(before);
    });

    test('el cambio queda en la auditoría con el valor anterior y el nuevo de lo que cambió', async () => {
      const { barrio, admin, save } = await freshCommunity();
      await save({ ...FACTORY, consultationTimeoutSeconds: 90, deliveryStayMinutes: 45 });
      expect(await auditOf(barrio)).toEqual([
        {
          actor_user_id: admin.id,
          entity_id: barrio,
          detail: {
            changed: {
              consultationTimeoutSeconds: { from: 60, to: 90 },
              deliveryStayMinutes: { from: 60, to: 45 },
            },
          },
        },
      ]);
    });

    test('guardar sin cambiar nada no suma una entrada de auditoría', async () => {
      const { barrio, save } = await freshCommunity();
      expect((await save(FACTORY)).status).toBe(200);
      expect(await auditOf(barrio)).toEqual([]);
    });

    test.each([
      ['una espera de 14 segundos', { consultationTimeoutSeconds: 14 }],
      ['una espera de 601 segundos', { consultationTimeoutSeconds: 601 }],
      ['un margen negativo', { invitationMarginHours: -1 }],
      ['un margen de 13 horas', { invitationMarginHours: 13 }],
      ['invitaciones de 0 días', { maxInvitationDays: 0 }],
      ['invitaciones de 366 días', { maxInvitationDays: 366 }],
      ['un delivery de 4 minutos', { deliveryStayMinutes: 4 }],
      ['un delivery de más de un día', { deliveryStayMinutes: 1441 }],
      ['un servicio de 14 minutos', { serviceStayMinutes: 14 }],
      ['un servicio de más de un día', { serviceStayMinutes: 1441 }],
      ['un número con decimales', { consultationTimeoutSeconds: 60.5 }],
      ['un minuto para responder la consulta', { consultationAnswerMinutes: 1 }],
      ['una aprobación de 4 horas y un minuto', { approvalValidMinutes: 241 }],
      ['dejar entrar a un evento 5 horas antes', { eventEarlyEntryMinutes: 300 }],
      ['un rechazo que no dura ni una hora', { rejectionHours: 0 }],
      ['un rechazo de más de 3 días', { rejectionHours: 73 }],
      ['paquetes a la vista menos de una semana', { parcelHistoryDays: 6 }],
      ['avisar un seguro con más de 90 días', { insuranceNoticeDays: 91 }],
      ['guardar las fotos del puesto menos de 30 días', { movementPhotoDays: 29 }],
      ['un número escrito como texto', { maxInvitationDays: '30' }],
      ['un ajuste que no existe', { horarioDeVisitas: 8 }],
    ])('rechaza %s y no guarda nada', async (_caso, change) => {
      const before = await settingsOf(barrioA);
      const res = await save('adminA', { ...FACTORY, ...change });
      expect(res.status).toBe(400);
      expect(await settingsOf(barrioA)).toEqual(before);
    });

    test('hay que mandar todas las reglas: si falta una, no se guarda', async () => {
      const { consultationTimeoutSeconds: _omitted, ...incomplete } = FACTORY;
      expect((await save('adminA', incomplete)).status).toBe(400);
    });
  });
});
