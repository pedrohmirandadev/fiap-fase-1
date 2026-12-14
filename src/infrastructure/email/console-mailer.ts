import type { EmailMessage, Mailer } from '../../application/mailer';

/** Usado quando SMTP_HOST não está configurado: registra o envio sem depender de servidor de e-mail. */
export class ConsoleMailer implements Mailer {
  constructor(private readonly log: (message: string) => void = console.info) {}

  async send(message: EmailMessage): Promise<void> {
    this.log(`[e-mail] para=${message.to} assunto="${message.subject}"`);
  }
}
