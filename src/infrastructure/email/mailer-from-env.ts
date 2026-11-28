import type { Mailer } from '../../application/mailer';
import { ConsoleMailer } from './console-mailer';
import { SmtpMailer, type SmtpSettings } from './smtp-mailer';

type Environment = Record<string, string | undefined>;

export const DEFAULT_MAIL_FROM = 'Oficina <no-reply@oficina.local>';

export function smtpSettingsFromEnv(env: Environment): SmtpSettings | undefined {
  const host = env.SMTP_HOST?.trim();
  if (!host) return undefined;
  const port = Number(env.SMTP_PORT ?? 587);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) throw new Error('SMTP_PORT deve ser uma porta TCP válida');
  return {
    host, port, secure: env.SMTP_SECURE === 'true',
    ...(env.SMTP_USER ? { user: env.SMTP_USER, password: env.SMTP_PASSWORD ?? '' } : {}),
    from: env.MAIL_FROM?.trim() || DEFAULT_MAIL_FROM
  };
}

export function createMailerFromEnv(env: Environment = process.env): Mailer {
  const settings = smtpSettingsFromEnv(env);
  return settings ? SmtpMailer.fromSettings(settings) : new ConsoleMailer();
}
