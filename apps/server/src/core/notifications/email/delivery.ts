import { setTimeout as sleep } from "node:timers/promises";
import type { Notification } from "@fogarr/core/contract";
import { REMINDERS_SCOPE } from "@fogarr/core/contract";
import { isModuleId, type EntityRef } from "@fogarr/core/kernel";
import { tenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { documentReadersFrom } from "@/core/document-access";
import { isOpenToHousehold } from "@/core/entity-visibility";
import { defineJob } from "@/core/jobs";
import { logger, type JobDef } from "@/core/kernel";
import { isMailActive, MailError, mailSettings, mailTranslator, sendMail, webUrl, type MailContent, type MailItem } from "@/core/mail";
import { notificationsConfig, renderNotifications, visibleNotifications, type NotificationRow } from "../notifications.service";
import { loadPreferences } from "../preference-store";
import { admits, isAccountNotice, scopeOf } from "../scope";
import { mayNameInMail } from "./privacy";
import { isReminderNoticeCurrent, reminderIdOf } from "./reminders";
import { EMAIL_DELIVER_JOB } from "./state";

// Entrega del canal `EMAIL` (docs/spec/01-nucleo.md, RF-NUC-92). Un correo por destinatario, hogar y
// tanda; los de seguridad de la cuenta, cada uno en el suyo. Lo que se manda se RESERVA antes, en una
// transacción corta, y se envía fuera de ella: otro proceso no lo repite y nadie espera a un servidor
// de correo con filas bloqueadas. Al registro solo van recuentos y códigos.

const MINUTE_MS = 60_000;
/** Un aviso de hace más de un día ya no se envía: queda en la bandeja. */
const MAX_AGE_MS = 24 * 60 * MINUTE_MS;
export const EMAIL_MAX_ATTEMPTS = 6;
/** Espera tras el intento `n` (desde 1): 2, 8, 32, 128 y 512 minutos. */
export const emailRetryDelayMs = (attempt: number) => 2 * MINUTE_MS * 4 ** Math.max(0, attempt - 1);
/** Lo que dura una reserva: más que un pase entero, para que nadie la dé por abandonada antes de tiempo. */
const RESERVATION_MS = 5 * MINUTE_MS;
/** Correos y duración de un pase; el resto, en el siguiente. */
const MAX_GROUPS = 50;
const MAX_PASS_MS = 2 * MINUTE_MS;
/** Avisos que nombra un correo; de los demás se dice cuántos son. */
const MAX_ITEMS = 10;

export interface DeliverEmailOptions {
  now: Date;
  signal?: AbortSignal | undefined;
}

export interface DeliverEmailResult {
  /** Correos. Los demás recuentos son avisos. */
  mails: number;
  sent: number;
  skipped: number;
  failed: number;
  retried: number;
}

interface Group {
  householdId: string;
  recipientMemberId: string;
  /** Un aviso de la cuenta va solo. */
  accountNoticeId: string | null;
}

interface ClaimedRow extends NotificationRow {
  householdId: string;
  recipientMemberId: string;
  dedupeKey: string | null;
  /** Contando el que empieza. */
  emailAttempts: number;
}

interface Recipient {
  userId: string;
  email: string;
  locale: string | null;
  household: string;
}

/** Lo pendiente. Un hogar a la espera de borrarse no escribe (RF-NUC-28): si se recupera, lo que siga siendo reciente. */
const pendingRows = () =>
  getRootDb()
    .selectFrom("core_notification")
    .where("emailStatus", "=", "PENDING")
    .where((eb) =>
      eb.not(eb.exists(eb.selectFrom("core_household as h").select("h.id").whereRef("h.id", "=", "core_notification.householdId").where("h.removalDueAt", "is not", null))),
    );

async function finish(ids: readonly string[], status: "SENT" | "SKIPPED" | "FAILED"): Promise<void> {
  if (ids.length === 0) return;
  await getRootDb().updateTable("core_notification").set({ emailStatus: status, emailNextAttemptAt: null }).where("id", "in", [...ids]).where("emailStatus", "=", "PENDING").execute();
}

/** Lo que ya no se va a enviar: demasiado viejo o sin intentos. */
async function expire(now: Date): Promise<number> {
  const rows = await getRootDb()
    .updateTable("core_notification")
    .set({ emailStatus: "FAILED", emailNextAttemptAt: null })
    .where("emailStatus", "=", "PENDING")
    .where((eb) =>
      eb.or([
        eb("createdAt", "<", new Date(now.getTime() - MAX_AGE_MS)),
        eb.and([eb("emailAttempts", ">=", EMAIL_MAX_ATTEMPTS), eb("emailNextAttemptAt", "<=", now)]),
      ]),
    )
    .returning("id")
    .execute();
  return rows.length;
}

/** A quién le toca ya un correo: primero la seguridad de la cuenta y después por antigüedad. */
async function dueGroups(now: Date): Promise<Group[]> {
  const rows = await pendingRows()
    .select(["id", "householdId", "recipientMemberId", "type"])
    .where((eb) => eb.or([eb("emailNextAttemptAt", "is", null), eb("emailNextAttemptAt", "<=", now)]))
    .orderBy("createdAt")
    .orderBy("id")
    .execute();
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const accountNoticeId = isAccountNotice(row.type) ? row.id : null;
    groups.set(accountNoticeId ?? row.recipientMemberId, { householdId: row.householdId, recipientMemberId: row.recipientMemberId, accountNoticeId });
  }
  return [...groups.values()].sort((a, b) => Number(b.accountNoticeId !== null) - Number(a.accountNoticeId !== null));
}

/**
 * Reserva lo pendiente del grupo, también lo que aún esperaba: así no salen dos correos seguidos.
 * Vacío si otro proceso lo tiene o si algo del grupo se está enviando o se reintenta enseguida.
 */
async function claim(group: Group, now: Date): Promise<ClaimedRow[]> {
  return getRootDb()
    .transaction()
    .execute(async (trx) => {
      // La fila del miembro hace de turno: dos pases a la vez no se reparten un mismo correo.
      const turn = await trx
        .selectFrom("core_member")
        .select("id")
        .where("householdId", "=", group.householdId)
        .where("id", "=", group.recipientMemberId)
        .forNoKeyUpdate()
        .skipLocked()
        .executeTakeFirst();
      if (!turn) return [];
      const pending = await trx
        .selectFrom("core_notification")
        .select(["id", "type", "emailAttempts", "emailNextAttemptAt"])
        .where("householdId", "=", group.householdId)
        .where("recipientMemberId", "=", group.recipientMemberId)
        .where("emailStatus", "=", "PENDING")
        .$if(group.accountNoticeId !== null, (query) => query.where("id", "=", group.accountNoticeId as string))
        .orderBy("id")
        .forUpdate()
        .skipLocked()
        .execute();
      const candidates = pending.filter((row) => row.emailAttempts < EMAIL_MAX_ATTEMPTS && (group.accountNoticeId !== null || !isAccountNotice(row.type)));
      const waitOf = (row: (typeof candidates)[number]) => (row.emailNextAttemptAt?.getTime() ?? 0) - now.getTime();
      // Lo que espera un reintento no se adelanta: gastaría en minutos los intentos que duran horas.
      const rows = candidates.filter((row) => row.emailAttempts === 0 || waitOf(row) <= 0);
      const isBusy = candidates.some((row) => row.emailAttempts > 0 && waitOf(row) > 0 && waitOf(row) <= RESERVATION_MS);
      if (isBusy || !rows.some((row) => waitOf(row) <= 0)) return [];
      return trx
        .updateTable("core_notification")
        .set((eb) => ({ emailAttempts: eb("emailAttempts", "+", 1), emailNextAttemptAt: new Date(now.getTime() + RESERVATION_MS) }))
        .where("id", "in", rows.map((row) => row.id))
        .returning(["id", "householdId", "recipientMemberId", "type", "titleKey", "bodyKey", "params", "refModule", "refType", "refId", "readAt", "createdAt", "dedupeKey", "emailAttempts"])
        .execute();
    });
}

async function recipientOf({ householdId, recipientMemberId }: Group): Promise<Recipient | null> {
  const row = await getRootDb()
    .selectFrom("core_member as m")
    .innerJoin("core_user as u", "u.id", "m.userId")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .select(["u.id as userId", "u.email", "u.locale", "h.name as household"])
    .where("m.householdId", "=", householdId)
    .where("m.id", "=", recipientMemberId)
    .where("m.status", "=", "ACTIVE")
    .where("u.disabledAt", "is", null)
    .where("h.removalDueAt", "is", null)
    .executeTakeFirst();
  return row?.email ? { ...row, email: row.email } : null;
}

/** De lo reservado, lo que todavía hay que decirle: sin leer, vigente, visible para él y sin apagar. */
async function stillWorthSending(rows: readonly ClaimedRow[], { householdId, recipientMemberId }: Group, { userId }: Recipient): Promise<ClaimedRow[]> {
  const root = getRootDb();
  const preferencesOf = await loadPreferences(root, [{ householdId, userId }]);
  const wanted = await visibleNotifications(rows.filter((row) => row.readAt === null && admits(preferencesOf({ householdId, userId }), row.type, "EMAIL")));

  const reminderIds = wanted.flatMap((row) => reminderIdOf(row.dedupeKey) ?? []);
  const reminders =
    reminderIds.length === 0
      ? []
      : await root.selectFrom("core_reminder").select(["id", "status", "dueDate", "dueAt", "snoozedUntil"]).where("householdId", "=", householdId).where("id", "in", reminderIds).execute();
  const reminderById = new Map(reminders.map((reminder) => [reminder.id, reminder]));

  const readableDocuments = new Map<string, boolean>();
  for (const { refModule, refType, refId } of wanted) {
    if (refModule !== "core" || refType !== "document" || refId === null || readableDocuments.has(refId)) continue;
    const readers = await documentReadersFrom(tenantDb(root, householdId), refId, { disabledModules: notificationsConfig().disabledModules });
    readableDocuments.set(refId, readers.includes(recipientMemberId));
  }
  return wanted.filter(
    (row) =>
      (scopeOf(row.type) !== REMINDERS_SCOPE || isReminderNoticeCurrent(row, reminderById.get(reminderIdOf(row.dedupeKey) ?? ""))) &&
      (row.refModule !== "core" || row.refType !== "document" || readableDocuments.get(row.refId ?? "") === true),
  );
}

const entityOf = ({ refModule, refType, refId }: NotificationRow): EntityRef | null =>
  refModule !== null && refType !== null && refId !== null && isModuleId(refModule) ? { moduleId: refModule, entityType: refType, entityId: refId } : null;

async function contentOf(rows: readonly ClaimedRow[], group: Group, recipient: Recipient): Promise<{ locale: ReturnType<typeof mailTranslator>["locale"]; content: MailContent }> {
  const { locale, t } = mailTranslator(recipient.locale);
  const { householdId } = group;
  const render = await renderNotifications(tenantDb(getRootDb(), householdId), householdId, rows, { translate: t });
  const inbox = webUrl(`/h/${householdId}/notifications`);
  const urlOf = (notice: Notification) => (notice.path === null ? inbox : webUrl(notice.path));

  if (group.accountNoticeId !== null) {
    const row = rows[0] as ClaimedRow;
    const notice = render(row);
    // El de una copia fallida llega por administrar la instancia, no por la cuenta.
    const about = row.type === "core.account.backupFailed" ? "instance" : "account";
    return {
      locale,
      content: {
        subject: notice.title,
        title: notice.title,
        paragraphs: [notice.body],
        action: { label: t(`core.mail.${about}.open`), url: webUrl(notice.path ?? "/account") },
        footer: [t(`core.mail.${about}.footer`, { instance: mailSettings().instanceName })],
      },
    };
  }

  const { household } = recipient;
  const { descriptors } = notificationsConfig();
  const newestFirst = rows.toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const nameable = new Set<ClaimedRow>();
  for (const row of newestFirst) if (mayNameInMail(descriptors, row) && (await isOpenToHousehold(tenantDb(getRootDb(), householdId), entityOf(row)))) nameable.add(row);
  const named = newestFirst.filter((row) => nameable.has(row)).slice(0, MAX_ITEMS);
  const items: MailItem[] = named.map((row) => {
    const notice = render(row);
    return { title: notice.title, body: notice.body, url: urlOf(notice) };
  });
  // Lo privado, sin nombrarlo y sin su ruta, que diría de qué es. Varios se cuentan, no se repiten.
  if (items.length < MAX_ITEMS && newestFirst.some((row) => !nameable.has(row))) items.push({ title: t("core.mail.notice.genericBody"), url: inbox });
  const footer = {
    footer: [t("core.mail.notice.footer", { household })],
    footerLink: { label: t("core.mail.notice.preferences"), url: webUrl("/account/notifications") },
  };

  const [only] = items;
  if (rows.length === 1 && only) {
    return {
      locale,
      content: {
        subject: t("core.mail.notice.subject", { title: only.title, household }),
        title: only.title,
        paragraphs: only.body ? [only.body] : [],
        action: { label: t("core.mail.notice.open"), url: only.url ?? inbox },
        ...footer,
      },
    };
  }
  const subject = t("core.mail.notice.manySubject", { count: rows.length, household });
  const rest = rows.length - items.length;
  if (rest > 0) items.push({ title: t("core.mail.notice.more", { count: rest }), url: inbox });
  return { locale, content: { subject, title: subject, items, action: { label: t("core.mail.notice.seeAll"), url: inbox }, ...footer } };
}

/** Anota un envío fallido: otro intento más tarde o, si no puede salir bien o ya no quedan, fallido. */
async function recordFailure(rows: readonly ClaimedRow[], error: unknown, now: Date, result: DeliverEmailResult): Promise<void> {
  // Lo que quizá ya ha salido se repite una vez, y no seis.
  const limit = !(error instanceof MailError) ? EMAIL_MAX_ATTEMPTS : !error.retryable ? 0 : error.uncertain ? 2 : EMAIL_MAX_ATTEMPTS;
  const [lost, again] = [rows.filter((row) => row.emailAttempts >= limit), rows.filter((row) => row.emailAttempts < limit)];
  await finish(lost.map((row) => row.id), "FAILED");
  for (const attempts of new Set(again.map((row) => row.emailAttempts))) {
    await getRootDb()
      .updateTable("core_notification")
      .set({ emailNextAttemptAt: new Date(now.getTime() + emailRetryDelayMs(attempts)) })
      .where("id", "in", again.filter((row) => row.emailAttempts === attempts).map((row) => row.id))
      .where("emailStatus", "=", "PENDING")
      .execute();
  }
  result.failed += lost.length;
  result.retried += again.length;
}

/**
 * Un pase de entrega (`core.notifications.email`, cada minuto). Repetirlo o ejecutarlo en dos procesos
 * a la vez no duplica correos. Sin correo configurado no hace nada.
 *
 * Un fallo del servicio de correo corta el pase: los demás destinatarios esperan al siguiente sin
 * gastar un intento. Uno de un destinatario solo le afecta a él.
 */
export async function deliverPendingEmail({ now, signal }: DeliverEmailOptions): Promise<DeliverEmailResult> {
  const result: DeliverEmailResult = { mails: 0, sent: 0, skipped: 0, failed: 0, retried: 0 };
  if (!isMailActive()) return result;
  const startedAt = performance.now();
  result.failed += await expire(now);

  let attempts = 0;
  for (const group of await dueGroups(now)) {
    if (signal?.aborted || attempts >= MAX_GROUPS || performance.now() - startedAt > MAX_PASS_MS) break;
    const claimed = await claim(group, now);
    if (claimed.length === 0) continue;
    const recipient = await recipientOf(group);
    const rows = recipient ? await stillWorthSending(claimed, group, recipient) : [];
    const dropped = claimed.filter((row) => !rows.includes(row));
    await finish(dropped.map((row) => row.id), "SKIPPED");
    result.skipped += dropped.length;
    if (!recipient || rows.length === 0) continue;

    attempts += 1;
    try {
      await sendMail({ to: recipient.email, ...(await contentOf(rows, group, recipient)), signal });
    } catch (error) {
      // Lo que no es un fallo de correo es nuestro (un texto, un enlace): no corta a los demás.
      if (!(error instanceof MailError)) logger.error({ job: EMAIL_DELIVER_JOB, err: error }, "no se ha podido preparar un correo de avisos");
      await recordFailure(rows, error, now, result);
      if (error instanceof MailError && error.serviceDown) break;
      continue;
    }
    const sentIds = rows.map((row) => row.id);
    // Ha salido: si no se anota, se repetiría al caducar la reserva.
    await finish(sentIds, "SENT").catch(async () => {
      await sleep(1_000);
      await finish(sentIds, "SENT");
    });
    result.mails += 1;
    result.sent += rows.length;
  }
  return result;
}

export const emailJobs: readonly JobDef[] = [
  defineJob({
    name: EMAIL_DELIVER_JOB,
    cron: "* * * * *",
    exclusive: true,
    // Cada aviso lleva sus propios reintentos.
    retryLimit: 0,
    expireInSeconds: 300,
    handler: async () => async (_payload, run) => {
      const result = await deliverPendingEmail({ now: run.now, signal: run.signal });
      if (Object.values(result).some((count) => count > 0)) logger.info({ job: EMAIL_DELIVER_JOB, ...result }, "entrega de avisos por correo");
    },
  }),
];
