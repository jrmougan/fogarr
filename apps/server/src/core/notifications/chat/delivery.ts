import { setTimeout as sleep } from "node:timers/promises";
import type { Locale } from "@fogarr/core/i18n";
import { tenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { pickLocale, type Translate } from "@/core/i18n";
import { defineJob } from "@/core/jobs";
import { logger, type JobDef } from "@/core/kernel";
import { renderNotifications, type NotificationRow } from "../notifications.service";
import { isAccountNotice } from "../scope";
import { stillWorthSending } from "../still-worth";
import { ChatError, sendChat } from "./hermes";
import { CHAT_DELIVER_JOB, chatSettings, isChatActive } from "./state";

// Entrega del canal `CHAT` (docs/spec/01-nucleo.md, RF-NUC-178). Un mensaje por aviso. Cada uno se
// RESERVA antes de enviarlo y se envía fuera de toda transacción. Al registro solo van recuentos y
// códigos: ni el texto ni el perfil.

const MINUTE_MS = 60_000;
/** Un aviso de hace más de un día ya no se envía: queda en la bandeja. */
export const CHAT_MAX_AGE_MS = 24 * 60 * MINUTE_MS;
/** Más que un pase entero, para que nadie dé la reserva por abandonada antes de tiempo. */
const RESERVATION_MS = 5 * MINUTE_MS;
const MAX_PASS_MS = 2 * MINUTE_MS;
const MAX_MESSAGES = 100;
const TITLE_MAX = 120;
const BODY_MAX = 300;

/** Lo que se espera a reintentar: tanto como lleva esperando, entre un minuto y una hora. */
export const chatRetryDelayMs = (ageMs: number): number => Math.min(Math.max(ageMs, MINUTE_MS), 60 * MINUTE_MS);

export interface DeliverChatResult {
  sent: number;
  skipped: number;
  failed: number;
  retried: number;
}

interface ClaimedRow extends NotificationRow {
  householdId: string;
  recipientMemberId: string;
  dedupeKey: string | null;
  chatFailures: number;
}

interface Recipient {
  userId: string;
  profile: string;
  locale: string | null;
  household: string;
}

/** Una sola línea, sin caracteres de control y acotada: lo que escribe otra persona no puede simular otro mensaje. */
export function chatLine(text: string, max: number): string {
  const line = Array.from(text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim());
  return line.length > max ? `${line.slice(0, max - 1).join("")}…` : line.join("");
}

export function chatTranslator(userLocale: string | null): Translate {
  const { translator, defaultLocale } = chatSettings();
  const locale: Locale = pickLocale({ userLocale, acceptLanguage: null, fallback: defaultLocale });
  return translator ? translator(locale) : (key) => key;
}

async function finish(id: string, status: "SENT" | "SKIPPED" | "FAILED"): Promise<void> {
  await getRootDb().updateTable("core_notification").set({ chatStatus: status, chatNextAttemptAt: null }).where("id", "=", id).where("chatStatus", "=", "PENDING").execute();
}

async function expire(now: Date): Promise<number> {
  const rows = await getRootDb()
    .updateTable("core_notification")
    .set({ chatStatus: "FAILED", chatNextAttemptAt: null })
    .where("chatStatus", "=", "PENDING")
    .where("createdAt", "<", new Date(now.getTime() - CHAT_MAX_AGE_MS))
    .returning("id")
    .execute();
  return rows.length;
}

async function dueIds(now: Date): Promise<{ id: string; recipientMemberId: string }[]> {
  return (
    getRootDb()
      .selectFrom("core_notification as n")
      .select(["n.id", "n.recipientMemberId"])
      .where("n.chatStatus", "=", "PENDING")
      .where((eb) => eb.or([eb("n.chatNextAttemptAt", "is", null), eb("n.chatNextAttemptAt", "<=", now)]))
      // Un hogar a la espera de borrarse no avisa (RF-NUC-28): si se recupera, lo que siga siendo reciente.
      .where((eb) => eb.not(eb.exists(eb.selectFrom("core_household as h").select("h.id").whereRef("h.id", "=", "n.householdId").where("h.removalDueAt", "is not", null))))
      .orderBy("n.createdAt")
      .orderBy("n.id")
      .limit(MAX_MESSAGES)
      .execute()
  );
}

/** Reserva el aviso; `undefined` si otro proceso se ha adelantado. */
function claim(id: string, now: Date): Promise<ClaimedRow | undefined> {
  return getRootDb()
    .updateTable("core_notification")
    .set({ chatNextAttemptAt: new Date(now.getTime() + RESERVATION_MS) })
    .where("id", "=", id)
    .where("chatStatus", "=", "PENDING")
    .where((eb) => eb.or([eb("chatNextAttemptAt", "is", null), eb("chatNextAttemptAt", "<=", now)]))
    .returning(["id", "householdId", "recipientMemberId", "type", "titleKey", "bodyKey", "params", "refModule", "refType", "refId", "readAt", "createdAt", "dedupeKey", "chatFailures"])
    .executeTakeFirst();
}

async function recipientOf({ householdId, recipientMemberId }: ClaimedRow): Promise<Recipient | null> {
  const row = await getRootDb()
    .selectFrom("core_member as m")
    .innerJoin("core_user as u", "u.id", "m.userId")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .select(["u.id as userId", "u.chatProfile", "u.locale", "h.name as household"])
    .where("m.householdId", "=", householdId)
    .where("m.id", "=", recipientMemberId)
    .where("m.status", "=", "ACTIVE")
    .where("u.disabledAt", "is", null)
    .where("h.removalDueAt", "is", null)
    .executeTakeFirst();
  return row?.chatProfile ? { userId: row.userId, profile: row.chatProfile, locale: row.locale, household: row.household } : null;
}

async function textOf(row: ClaimedRow, recipient: Recipient): Promise<string> {
  const translate = chatTranslator(recipient.locale);
  const { publicUrl } = chatSettings();
  // La seguridad de la cuenta no se cuenta en una conversación que lee el modelo.
  if (isAccountNotice(row.type)) return `🔔 ${translate("core.notifications.chat.account")}\n${publicUrl}/account`;
  const render = await renderNotifications(tenantDb(getRootDb(), row.householdId), row.householdId, [row], { translate });
  const { title, body, path } = render(row);
  return [`🔔 ${chatLine(title, TITLE_MAX)} · ${chatLine(recipient.household, TITLE_MAX)}`, chatLine(body, BODY_MAX), `${publicUrl}${path ?? `/h/${row.householdId}/notifications`}`].filter(Boolean).join("\n");
}

/**
 * Un pase de entrega (`core.notifications.chat`, al avisar y cada minuto). Dos a la vez no duplican
 * mensajes. Sin Hermes configurado no hace nada. Un fallo pasajero se reintenta hasta que el aviso
 * cumple un día; si Hermes no responde, el pase se corta.
 */
export async function deliverPendingChat({ now, signal }: { now: Date; signal?: AbortSignal | undefined }): Promise<DeliverChatResult> {
  const result: DeliverChatResult = { sent: 0, skipped: 0, failed: 0, retried: 0 };
  if (!isChatActive()) return result;
  const startedAt = performance.now();
  result.failed += await expire(now);
  /** A quien Hermes acaba de fallarle no se le insiste en este pase. */
  const paused = new Set<string>();

  for (const due of await dueIds(now)) {
    if (signal?.aborted || performance.now() - startedAt > MAX_PASS_MS) break;
    if (paused.has(due.recipientMemberId)) continue;
    const row = await claim(due.id, now);
    if (!row) continue;
    const recipient = await recipientOf(row);
    const [current] = recipient ? await stillWorthSending([row], { householdId: row.householdId, recipientMemberId: row.recipientMemberId, userId: recipient.userId }, "CHAT") : [];
    if (!recipient || !current) {
      await finish(row.id, "SKIPPED");
      result.skipped += 1;
      continue;
    }
    try {
      await sendChat({ profile: recipient.profile, deliveryId: `${row.id}:${row.chatFailures}`, createdAt: row.createdAt, text: await textOf(row, recipient), signal });
    } catch (error) {
      const failure = error instanceof ChatError ? error : new ChatError("UNEXPECTED");
      if (failure !== error) logger.error({ job: CHAT_DELIVER_JOB, err: error }, "no se ha podido preparar un aviso para Hermes");
      else logger.warn({ job: CHAT_DELIVER_JOB, code: failure.code }, "Hermes no ha entregado un aviso");
      if (!failure.retryable) {
        await finish(row.id, "FAILED");
        result.failed += 1;
        continue;
      }
      const waitMs = Math.max(chatRetryDelayMs(now.getTime() - row.createdAt.getTime()), (failure.retryAfterSeconds ?? 0) * 1000);
      await getRootDb()
        .updateTable("core_notification")
        // Solo un fallo que Hermes ha confirmado cambia el identificador: tras un corte, repetirlo evita el duplicado.
        .set({ chatFailures: row.chatFailures + (failure.code === "DELIVERY" ? 1 : 0), chatNextAttemptAt: new Date(now.getTime() + waitMs) })
        .where("id", "=", row.id)
        .where("chatStatus", "=", "PENDING")
        .execute();
      result.retried += 1;
      paused.add(row.recipientMemberId);
      if (failure.serviceDown) break;
      continue;
    }
    // Ha salido: si no se anota, se repetiría al caducar la reserva.
    await finish(row.id, "SENT").catch(async () => {
      await sleep(1_000);
      await finish(row.id, "SENT");
    });
    result.sent += 1;
  }
  return result;
}

export const chatJobs: readonly JobDef[] = [
  defineJob({
    name: CHAT_DELIVER_JOB,
    cron: "* * * * *",
    exclusive: true,
    // Cada aviso lleva sus propios reintentos.
    retryLimit: 0,
    expireInSeconds: 300,
    handler: async () => async (_payload, run) => {
      const result = await deliverPendingChat({ now: run.now, signal: run.signal });
      if (Object.values(result).some((count) => count > 0)) logger.info({ job: CHAT_DELIVER_JOB, ...result }, "entrega de avisos a Hermes");
    },
  }),
];
