import { createTransport } from 'nodemailer';

export interface MailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
}

/** Cómo se manda el correo: el servidor SMTP del entorno, o lo que fijen las pruebas. */
export interface MailConfig {
  from: string;
  /** Dirección del panel (https://…), para armar los enlaces. */
  panelUrl: string;
  send: (message: MailMessage) => Promise<void>;
}

/** Arma el envío por SMTP desde el entorno; sin `SMTP_URL`, `MAIL_FROM` o `PANEL_URL` no hay correo. */
export function mailFromEnv(env: NodeJS.ProcessEnv): MailConfig | undefined {
  const url = env.SMTP_URL;
  const from = env.MAIL_FROM;
  const panelUrl = env.PANEL_URL?.replace(/\/+$/, '');
  if (!url || !from || !panelUrl) return undefined;
  const transport = createTransport(url);
  return {
    from,
    panelUrl,
    send: async (message) => {
      await transport.sendMail(message);
    },
  };
}
