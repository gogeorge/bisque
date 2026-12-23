import { createTransport } from "nodemailer";

export type Mail = { to: string; subject: string; text: string };
/** Plain text only, so nothing a user typed can become markup in someone's inbox. */
export interface Mailer {
  send(m: Mail): Promise<void>;
}

export function smtpMailer(url: string, from: string): Mailer {
  const t = createTransport(url);
  return { send: async (m) => void (await t.sendMail({ from, ...m, subject: oneLine(m.subject) })) };
}

export function memoryMailer(): Mailer & { sent: Mail[] } {
  const sent: Mail[] = [];
  return { sent, send: async (m) => void sent.push(m) };
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").slice(0, 200);
