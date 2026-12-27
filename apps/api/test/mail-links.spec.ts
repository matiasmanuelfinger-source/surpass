import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database } from '../src/db/database';
import { MailMessage } from '../src/mail/mailer';
import { appDatabase, createCommunity, createTestApp, createUser, login, unique } from './helpers';

/**
 * Con un servidor de correo configurado (`SMTP_URL`, `MAIL_FROM` y `PANEL_URL`), los enlaces de
 * activación y de cambio de contraseña que genera la administración salen solos al correo de la
 * persona. El enlace se sigue mostrando para mandarlo por WhatsApp. Sin correo, todo sigue igual.
 */
describe('enlaces por correo', () => {
  let db: Database;
  const sent: MailMessage[] = [];
  let failNext = false;

  async function setup(withMail: boolean) {
    const app = await createTestApp(
      withMail
        ? {
            mail: {
              from: 'SurPass <avisos@surpass.example>',
              panelUrl: 'https://panel.surpass.example',
              send: async (message: MailMessage) => {
                if (failNext) {
                  failNext = false;
                  throw new Error('el servidor de correo no contesta');
                }
                sent.push(message);
              },
            },
          }
        : {},
    );
    const barrio = await createCommunity(db);
    const admin = await createUser(db, { role: 'community_admin', communityId: barrio });
    const token = await login(app, admin);
    const api = () => request(app.getHttpServer());
    const as = { Authorization: `Bearer ${token}` };
    const addMember = async () => {
      const email = `${unique('nuevo')}@example.com`;
      const res = await api()
        .post(`/communities/${barrio}/members`)
        .set(as)
        .send({ email, fullName: 'Persona Nueva', role: 'guard' })
        .expect(201);
      return { userId: res.body.userId as string, email };
    };
    return { app, barrio, api, as, addMember };
  }

  beforeAll(() => {
    db = appDatabase();
  });
  afterAll(async () => {
    await db.close();
  });

  test('el enlace de activación sale solo al correo de la persona, con la dirección del panel', async () => {
    const { app, barrio, api, as, addMember } = await setup(true);
    const { userId, email } = await addMember();
    const res = await api().post(`/communities/${barrio}/members/${userId}/activation-link`).set(as).expect(201);
    expect(res.body).toMatchObject({ token: expect.any(String), emailedTo: email });
    const mail = sent.at(-1)!;
    expect(mail.to).toBe(email);
    expect(mail.from).toBe('SurPass <avisos@surpass.example>');
    expect(mail.subject).toMatch(/Activá tu cuenta/);
    expect(mail.text).toContain(`https://panel.surpass.example/activar?token=${encodeURIComponent(res.body.token)}`);
    expect(mail.text).toContain('Persona Nueva');
    await app.close();
  });

  test('el enlace para cambiar la contraseña también sale solo', async () => {
    const { app, barrio, api, as, addMember } = await setup(true);
    const { userId, email } = await addMember();
    await db.query("update users set password_hash = 'x' where id = $1", [userId]);
    const res = await api().post(`/communities/${barrio}/members/${userId}/password-reset-link`).set(as).expect(201);
    expect(res.body.emailedTo).toBe(email);
    const mail = sent.at(-1)!;
    expect(mail.to).toBe(email);
    expect(mail.subject).toMatch(/contraseña/);
    expect(mail.text).toContain(`https://panel.surpass.example/cambiar-clave?token=${encodeURIComponent(res.body.token)}`);
    await app.close();
  });

  test('si el correo falla, el enlace se genera igual para mandarlo a mano', async () => {
    const { app, barrio, api, as, addMember } = await setup(true);
    const { userId } = await addMember();
    failNext = true;
    const res = await api().post(`/communities/${barrio}/members/${userId}/activation-link`).set(as).expect(201);
    expect(res.body).toMatchObject({ token: expect.any(String), emailedTo: null });
    await app.close();
  });

  test('sin correo configurado no se manda nada y el enlace sale como siempre', async () => {
    const { app, barrio, api, as, addMember } = await setup(false);
    const before = sent.length;
    const { userId } = await addMember();
    const res = await api().post(`/communities/${barrio}/members/${userId}/activation-link`).set(as).expect(201);
    expect(res.body).toMatchObject({ token: expect.any(String), emailedTo: null });
    expect(sent).toHaveLength(before);
    await app.close();
  });
});
