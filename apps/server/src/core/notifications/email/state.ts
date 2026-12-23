import { isMailActive, mailSettings } from "@/core/mail";
import { createKicker } from "../kick";

export const EMAIL_DELIVER_JOB = "core.notifications.email";

const kicker = createKicker({ job: EMAIL_DELIVER_JOB, enqueue: (job) => mailSettings().enqueue(job, {}), delaysMs: () => [500, 3_000, 15_000] });

/** Un aviso de seguridad de la cuenta no espera al pase de cada minuto. */
export function kickEmailDelivery(): void {
  if (isMailActive()) kicker.kick();
}
