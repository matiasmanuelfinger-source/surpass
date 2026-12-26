import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config';
import { MailMessage } from './mail-config';

export type { MailMessage };

/**
 * Manda los correos de SurPass. Un correo que no sale nunca frena lo que lo generó: se anota en el
 * registro y quien lo pidió ve que no salió, para mandarlo a mano.
 */
@Injectable()
export class Mailer {
  private readonly logger = new Logger('Correo');

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get configured(): boolean {
    return this.config.mail !== undefined;
  }

  /** La dirección completa de una pantalla del panel, o null sin correo configurado. */
  panelLink(path: string): string | null {
    return this.config.mail ? `${this.config.mail.panelUrl}${path}` : null;
  }

  /** Manda el correo y dice si salió. */
  async send(to: string, subject: string, text: string): Promise<boolean> {
    const mail = this.config.mail;
    if (!mail) return false;
    try {
      await mail.send({ from: mail.from, to, subject, text });
      return true;
    } catch (err) {
      this.logger.warn(`No salió el correo «${subject}»: ${String(err)}`);
      return false;
    }
  }
}
