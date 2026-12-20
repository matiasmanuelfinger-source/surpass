import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { CredentialCodes } from '../src/authorizations/credential-codes';
import { localToday } from '../src/authorizations/validity';
import { Database } from '../src/db/database';
import { TEST_JWT_SECRET, appDatabase, createCommunity, createTestApp, createUser, ownerPool, unique } from './helpers';

/**
 * Límite de pedidos de la página del invitado: es pública, así que un enlace no puede usarse para
 * martillar la API. Cada enlace tiene su cuenta por minuto, aparte para mirar y para guardar.
 */
describe('límite de pedidos de la página del invitado', () => {
  let app: INestApplication;
  let db: Database;
  let owner: Pool;
  let barrio: string;
  let lotId: string;
  let personId: string;
  let userId: string;
  const codes = new CredentialCodes(TEST_JWT_SECRET);
  const TOO_MANY = 'Demasiados pedidos desde este enlace. Esperá un minuto y probá de nuevo.';

  const api = () => request(app.getHttpServer());
  const sql = <R extends Record<string, unknown> = { id: string }>(text: string, params: unknown[]) =>
    db.withCommunity(barrio, async (tx) => (await tx.query<R>(text, params)).rows);

  /** Una invitación de hoy con su enlace. */
  const newLink = async () => {
    const [{ id }] = await sql(
      `insert into authorizations (community_id, lot_id, kind, guest_name, valid_from, valid_until, max_uses,
                                   created_by_user_id, created_by_person_id, created_by_name)
       values ($1, $2, 'single', $3, $4, $4, 1, $5, $6, 'Olga Titular') returning id`,
      [barrio, lotId, 'Invitada ' + unique('l'), localToday(), userId, personId],
    );
    const [credential] = await sql(
      'insert into credentials (community_id, authorization_id) values ($1, $2) returning id',
      [barrio, id],
    );
    return { credentialId: credential.id, link: codes.linkToken({ credentialId: credential.id, communityId: barrio }) };
  };
  const view = (link: string) => api().get(`/public/invitations/${link}`);
  const save = (link: string) => api().post(`/public/invitations/${link}/guest`).send({ phone: '1' });
  /** Hace de cuenta que pasó un minuto, solo para ese enlace (otras suites corren a la vez). */
  const letPass = (credentialId: string) =>
    owner.query(
      `update public_link_hits set window_start = window_start - interval '1 minute' where credential_id = $1`,
      [credentialId],
    );

  beforeAll(async () => {
    app = await createTestApp();
    db = appDatabase();
    owner = ownerPool();
    barrio = await createCommunity(db);
    const user = await createUser(db, { role: 'owner', communityId: barrio });
    userId = user.id;
    [{ id: lotId }] = await sql('insert into lots (community_id, code) values ($1, $2) returning id', [
      barrio,
      unique('L'),
    ]);
    [{ id: personId }] = await sql(
      'insert into persons (community_id, full_name, user_id) values ($1, $2, $3) returning id',
      [barrio, 'Olga Titular', userId],
    );
    await sql('insert into lot_links (community_id, lot_id, person_id, kind) values ($1, $2, $3, $4)', [
      barrio,
      lotId,
      personId,
      'owner',
    ]);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    await owner.end();
  });

  test('un enlace se puede abrir 30 veces por minuto; la 31 frena y los otros enlaces siguen andando', async () => {
    const one = await newLink();
    for (let i = 0; i < 30; i++) expect((await view(one.link)).status).toBe(200);
    const blocked = await view(one.link);
    expect(blocked.status).toBe(429);
    expect(blocked.body.message).toBe(TOO_MANY);
    expect(blocked.headers['retry-after']).toBe('60');
    const other = await newLink();
    expect((await view(other.link)).status).toBe(200);
  });

  test('guardar datos tiene su propia cuenta: 10 por minuto, aunque estén mal', async () => {
    const one = await newLink();
    for (let i = 0; i < 10; i++) expect((await save(one.link)).status).toBe(400);
    const blocked = await save(one.link);
    expect(blocked.status).toBe(429);
    expect(blocked.body.message).toBe(TOO_MANY);
    // Mirar la invitación sigue andando: son cuentas separadas.
    expect((await view(one.link)).status).toBe(200);
  });

  test('pasado el minuto el enlace vuelve a andar', async () => {
    const one = await newLink();
    for (let i = 0; i < 10; i++) await save(one.link);
    expect((await save(one.link)).status).toBe(429);
    await letPass(one.credentialId);
    expect((await save(one.link)).status).toBe(400);
  });

  test('un enlace falso no llega a la base ni suma a la cuenta de nadie', async () => {
    const one = await newLink();
    const ref = codes.readLinkToken(one.link) as { credentialId: string; communityId: string };
    const forged = new CredentialCodes('otro-secreto-distinto-de-mas-de-32-caracteres').linkToken(ref);
    for (let i = 0; i < 35; i++) expect((await view(forged)).status).toBe(404);
    expect((await view(one.link)).status).toBe(200);
  });

  test('la cuenta no guarda el enlace ni datos del invitado', async () => {
    const one = await newLink();
    await view(one.link);
    const { rows } = await owner.query(
      'select row_to_json(h)::text as row from public_link_hits h where credential_id = $1',
      [one.credentialId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].row).not.toContain(one.link);
    expect(Object.keys(JSON.parse(rows[0].row)).sort()).toEqual(['credential_id', 'hits', 'kind', 'window_start']);
  });
});
