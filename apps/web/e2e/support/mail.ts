import { expect } from "@playwright/test";
import { MAILS_ORIGIN } from "../../playwright.config";

export interface FakeMail {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
}

/** Lo que ha recibido el servidor de correo falso para esa dirección, por orden de llegada. */
export async function mailsTo(address: string): Promise<FakeMail[]> {
  const response = await fetch(`${MAILS_ORIGIN}/mails?to=${encodeURIComponent(address)}`);
  return (await response.json()) as FakeMail[];
}

/** Espera al primer correo para esa dirección con ese asunto: sale en segundo plano, por la cola. */
export async function waitForMail(address: string, subject: RegExp): Promise<FakeMail> {
  const find = async () => (await mailsTo(address)).find((mail) => subject.test(mail.subject));
  await expect.poll(async () => (await find())?.subject ?? "", { timeout: 45_000 }).toMatch(subject);
  return (await find()) as FakeMail;
}
