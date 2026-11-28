import nodemailer from 'nodemailer';
import type { EmailMessage, Mailer } from '../../application/mailer';

export interface SmtpSettings {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user?: string;
  readonly password?: string;
  readonly from: string;
}

export interface MailTransport {
  sendMail(message: EmailMessage & { from: string }): Promise<unknown>;
}

/** Adaptador SMTP (Mailpit no ambiente local; provedor real configurado por Secret no cluster). */
export class SmtpMailer implements Mailer {
  constructor(private readonly transport: MailTransport, private readonly from: string) {}

  static fromSettings(settings: SmtpSettings): SmtpMailer {
    const transport = nodemailer.createTransport({
      host: settings.host, port: settings.port, secure: settings.secure,
      ...(settings.user ? { auth: { user: settings.user, pass: settings.password ?? '' } } : {}),
      connectionTimeout: 5_000, greetingTimeout: 5_000, socketTimeout: 10_000
    });
    return new SmtpMailer(transport, settings.from);
  }

  async send(message: EmailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...message });
  }
}
