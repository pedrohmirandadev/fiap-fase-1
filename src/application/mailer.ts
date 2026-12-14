export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** Porta de saída para envio de e-mails; o adaptador decide entre SMTP e log local. */
export interface Mailer {
  send(message: EmailMessage): Promise<void>;
}
