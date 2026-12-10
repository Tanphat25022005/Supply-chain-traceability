import nodemailer, { Transporter } from 'nodemailer';

/** One message to one recipient. */
export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** Sends email on the server's behalf (receipt links). */
export interface Mailer {
  send(mail: OutgoingMail): Promise<void>;
}

export interface SmtpConfig {
  host: string;
  port: number;
  /** true = TLS from the first byte (port 465); false = STARTTLS when the server offers it. */
  secure: boolean;
  user?: string;
  password?: string;
  /** The From address, e.g. "TraceChain <no-reply@example.com>". */
  from: string;
}

/**
 * A plain email address: one local part, one domain, nothing a header parser
 * could read as a second recipient, a comment or a display name (no quotes,
 * angle brackets, parentheses, commas, semicolons, whitespace). Stricter than
 * RFC 5322 on purpose — the address comes from a form, and the link it receives
 * is the buyer's only authorisation.
 */
const PLAIN_ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function isPlainEmailAddress(address: string): boolean {
  return address.length <= 254 && PLAIN_ADDRESS.test(address);
}

/** The part after the @, lower-cased. */
export function emailDomain(address: string): string {
  return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

/** "importer@buyer.com" → "i***@buyer.com": enough for the sender to recognise, not to copy. */
export function maskEmail(address: string): string {
  const at = address.lastIndexOf('@');
  return `${address.slice(0, 1)}***@${address.slice(at + 1)}`;
}

export class SmtpMailer implements Mailer {
  private readonly transporter: Transporter;

  constructor(private readonly config: SmtpConfig) {
    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: config.user ? { user: config.user, pass: config.password ?? '' } : undefined,
    });
  }

  async send(mail: OutgoingMail): Promise<void> {
    if (!isPlainEmailAddress(mail.to)) throw new Error('Refusing to send to a malformed address');
    await this.transporter.sendMail({
      from: this.config.from,
      // An address object, never a string to be parsed.
      to: { name: '', address: mail.to },
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }
}

/**
 * Development only: prints the message to the server log instead of sending
 * it. Never used in production (see mailerFromEnv) — the log is readable by
 * whoever runs the server, which on a real deployment would hand the buyer's
 * link back to the exporter.
 */
export class LogMailer implements Mailer {
  async send(mail: OutgoingMail): Promise<void> {
    console.log(`[mail:dev] To: ${mail.to}\n[mail:dev] Subject: ${mail.subject}\n${mail.text}`);
  }
}

/** Tests: keeps every message. */
export class MemoryMailer implements Mailer {
  readonly outbox: OutgoingMail[] = [];

  async send(mail: OutgoingMail): Promise<void> {
    this.outbox.push(mail);
  }
}

/**
 * SMTP_HOST set → real delivery. Otherwise a log mailer outside production,
 * and none at all in production: issuing a receipt link then fails rather than
 * leak the link somewhere the exporter could read it.
 */
export function mailerFromEnv(env: NodeJS.ProcessEnv = process.env): Mailer | undefined {
  const host = env.SMTP_HOST?.trim();
  if (host) {
    const from = env.MAIL_FROM?.trim();
    if (!from) throw new Error('MAIL_FROM is required when SMTP_HOST is set');
    const port = Number(env.SMTP_PORT ?? 587);
    if (!Number.isInteger(port) || port <= 0) throw new Error('SMTP_PORT must be a port number');
    return new SmtpMailer({
      host,
      port,
      secure: env.SMTP_SECURE === 'true' || port === 465,
      user: env.SMTP_USER || undefined,
      password: env.SMTP_PASSWORD || undefined,
      from,
    });
  }
  return env.NODE_ENV === 'production' ? undefined : new LogMailer();
}
