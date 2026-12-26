import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { resetSecondFactor } from '../src/cli/bootstrap';
import { base32Decode, stepOf, totpAt } from '../src/auth/totp';
import { Database } from '../src/db/database';
import { TestUser, appDatabase, createCommunity, createTestApp, createUser, login, ownerPool } from './helpers';

/**
 * Doble factor: además de la contraseña, un código de seis números de una app como Google
 * Authenticator. Obligatorio para el super admin y los administradores de organización y de
 * barrio (decisión de matt); cualquiera lo puede activar desde Mi cuenta.
 */
describe('doble factor', () => {
  let app: INestApplication;
  let db: Database;
  let owner: Pool;
  let barrio: string;

  const BAD_CODE = 'El código no es válido. Escribí el que muestra la app ahora.';
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = (token: string) => api().get('/me').set(bearer(token));
  const passwordStep = (user: TestUser) =>
    api().post('/auth/login').send({ email: user.email, password: user.password });
  const codeStep = (challenge: string, code: string) =>
    api().post('/auth/login/second-factor').send({ challenge, code });
  /** Código de la app para un momento: 0 es ahora, 1 el que viene. */
  const codeOf = (secret: Buffer, offset = 0) => totpAt(secret, stepOf() + offset);

  /** Activa el doble factor de una persona como lo haría desde el panel; devuelve su clave. */
  async function enroll(user: TestUser) {
    const token = await login(app, user);
    const setup = await api().post('/auth/second-factor/setup').set(bearer(token)).send();
    expect(setup.status).toBe(201);
    const secret = base32Decode(setup.body.secret);
    const enabled = await api()
      .post('/auth/second-factor/enable')
      .set(bearer(token))
      .send({ code: codeOf(secret) });
    expect(enabled.status).toBe(200);
    return {
      secret,
      oldToken: token,
      accessToken: enabled.body.accessToken as string,
      recoveryCodes: enabled.body.recoveryCodes as string[],
    };
  }
  /** Contraseña y después el código; devuelve la respuesta del segundo paso. */
  async function loginWith(user: TestUser, code: string) {
    const first = await passwordStep(user);
    expect(first.status).toBe(200);
    return codeStep(first.body.challenge, code);
  }
  const audits = async (action: string, entityId: string, community?: string) => {
    const sql = 'select actor_user_id, community_id from audit_log where action = $1 and entity_id = $2';
    if (!community) return (await owner.query(sql, [action, entityId])).rows;
    return db.withCommunity(community, async (tx) => (await tx.query(sql, [action, entityId])).rows);
  };

  beforeAll(async () => {
    app = await createTestApp({ requireSecondFactor: true });
    db = appDatabase();
    owner = ownerPool();
    barrio = await createCommunity(db);
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    await owner.end();
  });

  describe('a quién se le exige', () => {
    test.each(['community_admin', 'super_admin'] as const)(
      '%s sin doble factor solo puede activarlo: lo demás responde 403',
      async (role) => {
        const user = await createUser(db, { role, communityId: barrio });
        const token = await login(app, user);
        const res = await api().get(`/communities/${barrio}/members`).set(bearer(token));
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
          message: 'Tenés que activar el doble factor para seguir.',
          code: 'second_factor_required',
        });
        const who = await me(token);
        expect(who.status).toBe(200);
        expect(who.body.secondFactor).toEqual({
          required: true,
          enabled: false,
          enabledAt: null,
          recoveryCodesLeft: 0,
        });
      },
    );

    test('un administrador de organización también', async () => {
      const { rows } = await owner.query<{ id: string }>(
        "insert into organizations (name) values ('Org 2FA') returning id",
      );
      const user = await createUser(db, { role: 'org_admin', organizationId: rows[0].id });
      const token = await login(app, user);
      expect((await api().get('/communities').set(bearer(token))).status).toBe(403);
    });

    test('a la guardia y a los vecinos no se les exige', async () => {
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      const token = await login(app, guard);
      expect((await api().get(`/communities/${barrio}/guard/posts`).set(bearer(token))).status).toBe(200);
      expect((await me(token)).body.secondFactor).toEqual({
        required: false,
        enabled: false,
        enabledAt: null,
        recoveryCodesLeft: 0,
      });
    });

    test('sin doble factor se puede salir y cerrar las sesiones', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      expect(
        (
          await api()
            .post('/auth/logout')
            .set(bearer(await login(app, user)))
            .send()
        ).status,
      ).toBe(204);
      expect(
        (
          await api()
            .post('/auth/logout-all')
            .set(bearer(await login(app, user)))
            .send()
        ).status,
      ).toBe(204);
    });

    test('con el doble factor activado, el administrador trabaja normalmente', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const { accessToken } = await enroll(user);
      expect((await api().get(`/communities/${barrio}/members`).set(bearer(accessToken))).status).toBe(200);
    });
  });

  describe('activarlo', () => {
    test('la clave viene con el enlace para el QR de la app', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const res = await api()
        .post('/auth/second-factor/setup')
        .set(bearer(await login(app, user)))
        .send();
      expect(res.status).toBe(201);
      expect(res.body.secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(res.body.otpauthUrl).toBe(
        `otpauth://totp/SurPass:${encodeURIComponent(user.email)}?secret=${res.body.secret}&issuer=SurPass&digits=6&period=30`,
      );
    });

    test('la clave queda cifrada en la base, nunca a la vista', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const res = await api()
        .post('/auth/second-factor/setup')
        .set(bearer(await login(app, user)))
        .send();
      const { rows } = await owner.query<{ totp_secret: Buffer }>('select totp_secret from users where id = $1', [
        user.id,
      ]);
      expect(rows[0].totp_secret).toBeInstanceOf(Buffer);
      expect(rows[0].totp_secret.includes(base32Decode(res.body.secret))).toBe(false);
      expect(rows[0].totp_secret.toString('latin1')).not.toContain(res.body.secret);
    });

    test('se confirma con un código: devuelve una sesión nueva, diez códigos de recuperación y cierra las otras', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const elsewhere = await login(app, user);
      const { oldToken, accessToken, recoveryCodes } = await enroll(user);
      expect(recoveryCodes).toHaveLength(10);
      for (const code of recoveryCodes) expect(code).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}$/);
      expect(new Set(recoveryCodes).size).toBe(10);
      expect((await me(oldToken)).status).toBe(401);
      expect((await me(elsewhere)).status).toBe(401);
      const who = await me(accessToken);
      expect(who.body.secondFactor).toMatchObject({ required: true, enabled: true, recoveryCodesLeft: 10 });
      expect(Date.parse(who.body.secondFactor.enabledAt)).not.toBeNaN();
      expect(await audits('account.second_factor_enabled', user.id)).toEqual([
        { actor_user_id: user.id, community_id: null },
      ]);
    });

    test('de los códigos de recuperación se guarda solo la huella', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const { recoveryCodes } = await enroll(user);
      const { rows } = await owner.query<{ code_hash: string }>(
        'select code_hash from recovery_codes where user_id = $1',
        [user.id],
      );
      expect(rows).toHaveLength(10);
      for (const row of rows) expect(recoveryCodes).not.toContain(row.code_hash);
    });

    test('un código equivocado no lo activa', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const token = await login(app, user);
      await api().post('/auth/second-factor/setup').set(bearer(token)).send().expect(201);
      const res = await api().post('/auth/second-factor/enable').set(bearer(token)).send({ code: '000000' });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(BAD_CODE);
      expect((await me(token)).body.secondFactor.enabled).toBe(false);
    });

    test('sin pedir la clave antes no hay nada que confirmar', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const res = await api()
        .post('/auth/second-factor/enable')
        .set(bearer(await login(app, user)))
        .send({ code: '123456' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Primero pedí la clave para la app.');
    });

    test('pedir la clave otra vez reemplaza la anterior: vale la última que se escaneó', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const token = await login(app, user);
      const first = base32Decode((await api().post('/auth/second-factor/setup').set(bearer(token)).send()).body.secret);
      const second = base32Decode(
        (await api().post('/auth/second-factor/setup').set(bearer(token)).send()).body.secret,
      );
      const stale = await api()
        .post('/auth/second-factor/enable')
        .set(bearer(token))
        .send({ code: codeOf(first) });
      expect(stale.status).toBe(400);
      const ok = await api()
        .post('/auth/second-factor/enable')
        .set(bearer(token))
        .send({ code: codeOf(second) });
      expect(ok.status).toBe(200);
    });

    test('ya activado no se puede pedir otra clave', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const { accessToken } = await enroll(user);
      const res = await api().post('/auth/second-factor/setup').set(bearer(accessToken)).send();
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Ya tenés el doble factor activado.');
    });

    test('un guardia lo puede activar por su cuenta', async () => {
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      const { accessToken } = await enroll(guard);
      expect((await me(accessToken)).body.secondFactor).toMatchObject({ required: false, enabled: true });
    });
  });

  describe('ingresar con doble factor', () => {
    test('la contraseña sola no da la sesión: pide el código', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      await enroll(user);
      const res = await passwordStep(user);
      expect(res.status).toBe(200);
      expect(res.body.accessToken).toBeUndefined();
      expect(res.body.secondFactor).toBe(true);
      expect(typeof res.body.challenge).toBe('string');
    });

    test('con el código de la app entra', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const { secret } = await enroll(user);
      const res = await loginWith(user, codeOf(secret, 1));
      expect(res.status).toBe(200);
      expect((await api().get(`/communities/${barrio}/members`).set(bearer(res.body.accessToken))).status).toBe(200);
    });

    test('un código ya usado no sirve de nuevo', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const { secret } = await enroll(user);
      // El de ahora ya se usó al activarlo.
      const again = await loginWith(user, codeOf(secret));
      expect(again.status).toBe(401);
      expect(again.body.message).toBe(BAD_CODE);
      // El mismo código las dos veces: si se calculara de nuevo y justo cambia el período de 30 s,
      // sería otro código, válido.
      const next = codeOf(secret, 1);
      expect((await loginWith(user, next)).status).toBe(200);
      expect((await loginWith(user, next)).status).toBe(401);
    });

    test('un código inventado no entra', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const { secret } = await enroll(user);
      const wrong = codeOf(secret, 1) === '111111' ? '222222' : '111111';
      const res = await loginWith(user, wrong);
      expect(res.status).toBe(401);
      expect(res.body.message).toBe(BAD_CODE);
    });

    test('el paso de la contraseña no sirve como sesión', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      await enroll(user);
      const { challenge } = (await passwordStep(user)).body;
      expect((await me(challenge)).status).toBe(401);
    });

    test('un paso de contraseña inventado o de otro servidor no sirve', async () => {
      const res = await codeStep('no-es-un-paso-valido', '123456');
      expect(res.status).toBe(401);
      expect(res.body.message).toBe(
        'Pasaron más de 5 minutos o el ingreso no es válido. Ingresá de nuevo con tu contraseña.',
      );
    });

    test('cinco códigos equivocados frenan el ingreso aunque después llegue el correcto', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const { secret } = await enroll(user);
      const { challenge } = (await passwordStep(user)).body;
      const wrong = codeOf(secret, 1) === '111111' ? '222222' : '111111';
      for (let i = 0; i < 5; i++) expect((await codeStep(challenge, wrong)).status).toBe(401);
      const blocked = await codeStep(challenge, codeOf(secret, 1));
      expect(blocked.status).toBe(429);
      expect(blocked.body.message).toBe('Demasiados intentos fallidos. Esperá 15 minutos y probá de nuevo.');
    });

    test('si después de la contraseña le cerraron las sesiones, el código ya no entra', async () => {
      const user = await createUser(db, { role: 'community_admin', communityId: barrio });
      const { secret, accessToken } = await enroll(user);
      const { challenge } = (await passwordStep(user)).body;
      await api().post('/auth/logout-all').set(bearer(accessToken)).send().expect(204);
      expect((await codeStep(challenge, codeOf(secret, 1))).status).toBe(401);
    });

    describe('con un código de recuperación', () => {
      test('entra una vez por código, sin importar mayúsculas ni espacios, y queda en la auditoría', async () => {
        const user = await createUser(db, { role: 'community_admin', communityId: barrio });
        const { recoveryCodes } = await enroll(user);
        const res = await loginWith(user, ` ${recoveryCodes[3].toUpperCase()} `);
        expect(res.status).toBe(200);
        expect((await me(res.body.accessToken)).body.secondFactor.recoveryCodesLeft).toBe(9);
        expect(await audits('account.recovery_code_used', user.id)).toEqual([
          { actor_user_id: user.id, community_id: null },
        ]);
        const again = await loginWith(user, recoveryCodes[3]);
        expect(again.status).toBe(401);
      });

      test('el código de recuperación de otra persona no sirve', async () => {
        const ana = await createUser(db, { role: 'community_admin', communityId: barrio });
        const beto = await createUser(db, { role: 'community_admin', communityId: barrio });
        const { recoveryCodes } = await enroll(ana);
        await enroll(beto);
        expect((await loginWith(beto, recoveryCodes[0])).status).toBe(401);
      });
    });
  });

  describe('la administración lo quita si se perdió el teléfono', () => {
    const reset = async (who: TestUser, userId: string) =>
      api()
        .post(`/communities/${barrio}/members/${userId}/reset-second-factor`)
        .set(bearer((await enroll(who)).accessToken))
        .send();

    test('el administrador se lo quita a un jefe de seguridad: cierra sus sesiones y entra solo con la contraseña', async () => {
      const admin = await createUser(db, { role: 'community_admin', communityId: barrio });
      const jefe = await createUser(db, { role: 'security_chief', communityId: barrio });
      const { secret } = await enroll(jefe);
      const open = (await loginWith(jefe, codeOf(secret, 1))).body.accessToken;
      const res = await reset(admin, jefe.id);
      expect(res.status).toBe(204);
      expect((await me(open)).status).toBe(401);
      const again = await passwordStep(jefe);
      expect(typeof again.body.accessToken).toBe('string');
      expect((await me(again.body.accessToken)).body.secondFactor).toMatchObject({
        enabled: false,
        recoveryCodesLeft: 0,
      });
      expect(await audits('member.second_factor_reset', jefe.id, barrio)).toEqual([
        { actor_user_id: admin.id, community_id: barrio },
      ]);
    });

    test('a otro administrador se lo quita, y al entrar le pide activarlo de nuevo', async () => {
      const admin = await createUser(db, { role: 'community_admin', communityId: barrio });
      const other = await createUser(db, { role: 'community_admin', communityId: barrio });
      await enroll(other);
      expect((await reset(admin, other.id)).status).toBe(204);
      const token = (await passwordStep(other)).body.accessToken as string;
      expect((await api().get(`/communities/${barrio}/members`).set(bearer(token))).status).toBe(403);
    });

    test('nadie se lo quita a sí mismo', async () => {
      const admin = await createUser(db, { role: 'community_admin', communityId: barrio });
      const { accessToken } = await enroll(admin);
      const res = await api()
        .post(`/communities/${barrio}/members/${admin.id}/reset-second-factor`)
        .set(bearer(accessToken))
        .send();
      expect(res.status).toBe(409);
      expect(res.body.message).toBe(
        'No podés quitar el doble factor de tu propia cuenta. Pedíselo a otro administrador.',
      );
    });

    test('a quien no lo tiene activado no hay nada que quitarle', async () => {
      const admin = await createUser(db, { role: 'community_admin', communityId: barrio });
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      const res = await reset(admin, guard.id);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Esa persona no tiene el doble factor activado.');
    });

    test('el jefe de seguridad no se lo quita a la administración', async () => {
      const jefe = await createUser(db, { role: 'security_chief', communityId: barrio });
      const admin = await createUser(db, { role: 'community_admin', communityId: barrio });
      await enroll(admin);
      const res = await api()
        .post(`/communities/${barrio}/members/${admin.id}/reset-second-factor`)
        .set(bearer(await login(app, jefe)))
        .send();
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Solo podés quitar el doble factor del personal de guardia');
    });

    test('la lista de usuarios dice quién lo tiene activado', async () => {
      const admin = await createUser(db, { role: 'community_admin', communityId: barrio });
      const guard = await createUser(db, { role: 'guard', communityId: barrio });
      await enroll(guard);
      const { accessToken } = await enroll(admin);
      const list = (await api().get(`/communities/${barrio}/members`).set(bearer(accessToken))).body as {
        userId: string;
        secondFactor: boolean;
      }[];
      expect(list.find((m) => m.userId === guard.id)?.secondFactor).toBe(true);
      expect(list.find((m) => m.userId === admin.id)?.secondFactor).toBe(true);
    });
  });

  describe('desde el servidor, para el super admin que perdió todo', () => {
    test('el comando lo quita: entra con la contraseña y lo vuelve a activar', async () => {
      const superAdmin = await createUser(db, { role: 'super_admin' });
      await enroll(superAdmin);
      await resetSecondFactor(new Database(owner), superAdmin.email);
      const token = (await passwordStep(superAdmin)).body.accessToken as string;
      expect((await me(token)).body.secondFactor).toMatchObject({ required: true, enabled: false });
      expect(await audits('account.second_factor_reset_cli', superAdmin.id)).toEqual([
        { actor_user_id: null, community_id: null },
      ]);
    });

    test('con un correo que no existe avisa y no toca nada', async () => {
      await expect(resetSecondFactor(new Database(owner), 'nadie@example.com')).rejects.toThrow(
        'No hay ninguna cuenta con el correo nadie@example.com',
      );
    });
  });
});
