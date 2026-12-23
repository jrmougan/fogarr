import type { Locale } from "@fogarr/core/i18n";
import { FeatureDisabledError, NotFoundError, PolicyError, RateLimitedError, type EntityRef } from "@fogarr/core/kernel";
import { tenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { pickLocale, type Translate } from "@/core/i18n";
import { defineJob } from "@/core/jobs";
import { logger, type Actor, type JobDef } from "@/core/kernel";
import { consumeRateLimit, TEST_PUSH_RULE } from "@/core/rate-limit";
import { moduleNameKeyOf, pathOf, renderNotifications, visibleNotifications, type NotificationRow } from "../notifications.service";
import { loadPreferences } from "../preference-store";
import { admits, isAccountNotice } from "../scope";
import { PushHttpError } from "./http";
import { DEVICE_NOT_REGISTERED, type PushMessage, type PushProvider } from "./provider";
import { isPushActive, PUSH_DELIVER_JOB, PUSH_RECEIPTS_JOB, PUSH_TEST_JOB, pushSettings } from "./state";

// Entrega del canal `PUSH` (docs/spec/01-nucleo.md, RF-NUC-91; 05-clientes-y-api.md, apartado
// 5.4). Lo que sale hacia el servicio push por cada dispositivo es SOLO: el *token* push, un
// título, un cuerpo y `{ notificationId, path }`. Con `FOGARR_PUSH_CONTENT=generic` (por
// defecto) el título es el nombre del módulo o «Hogar» y el cuerpo, fijo («Tienes un aviso
// nuevo»): ni nombres, ni importes, ni textos escritos por nadie. `path` es una ruta de la web
// con identificadores opacos (`/h/<id>/…`).
//
// Nada de esto se registra: los registros llevan recuentos y códigos de error, nunca un
// *token*, un título, un cuerpo ni una ruta.

/** Notificaciones por pase. */
const DELIVER_BATCH = 100;
/** Pases por ejecución del trabajo (el resto, en la siguiente). */
const MAX_ROUNDS = 10;
/** Intentos de una notificación ante fallos pasajeros (429, 5xx, red) antes de darla por fallida. */
export const PUSH_MAX_ATTEMPTS = 5;
/** Espera tras el intento `n` (desde 1): 30 s, 2 min, 8 min, 32 min… */
export const pushRetryDelayMs = (attempt: number) => 30_000 * 4 ** Math.max(0, attempt - 1);
/** Un aviso de hace más de un día ya no se envía: queda en la bandeja. */
export const PUSH_MAX_AGE_MS = 24 * 60 * 60_000;
/** Expo tarda en tener el recibo de un envío: se consulta pasados 15 minutos. */
export const RECEIPT_DELAY_MS = 15 * 60_000;
/** Expo conserva los recibos 24 horas: un justificante más viejo se descarta. */
export const RECEIPT_MAX_AGE_MS = 24 * 60 * 60_000;

const TITLE_MAX = 100;
const BODY_MAX = 300;

/** Ruta que puede viajar en el aviso: `/h/<id>[/<segmento>…]`, solo con caracteres de identificador. */
const SAFE_PATH = /^\/h\/[A-Za-z0-9_-]{1,64}(\/[A-Za-z0-9_-]{1,64}){0,6}$/;

/** Título genérico de los avisos del núcleo que dicen de qué son sin decir de quién. */
const CORE_TITLE_KEYS: Record<string, string> = {
  "core.reminder.due": "core.notifications.push.reminderTitle",
  "core.reminder.unconfirmed": "core.notifications.push.reminderTitle",
  "core.rotation.empty": "core.notifications.push.reminderTitle",
};

const clip = (text: string, max: number) => (Array.from(text).length > max ? `${Array.from(text).slice(0, max - 1).join("")}…` : text);

function translatorFor(locale: Locale): Translate {
  const factory = pushSettings().translator;
  return factory ? factory(locale) : (key) => key;
}

function localeOf(userLocale: string | null, deviceLocale: string | null): Locale {
  return pickLocale({ userLocale, acceptLanguage: deviceLocale, fallback: pushSettings().defaultLocale });
}

/** Ruta de destino que viaja en el aviso: la de la entidad o, sin ella, la bandeja del hogar. */
export function pushPathOf(householdId: string, ref: EntityRef | null): string {
  const path = pathOf(householdId, ref);
  const fallback = `/h/${householdId}/notifications`;
  if (path !== null && SAFE_PATH.test(path)) return path;
  return SAFE_PATH.test(fallback) ? fallback : "/h";
}

/** Borra el *token* push de un dispositivo si sigue siendo el que se usó (`DeviceNotRegistered`). */
async function clearTokenIfUnchanged(deviceId: string, guard: { token: string } | { notChangedSince: Date }, now: Date): Promise<boolean> {
  let query = getRootDb()
    .updateTable("core_device")
    .set({ pushToken: null, pushProvider: null, pushTokenUpdatedAt: null, updatedAt: now })
    .where("id", "=", deviceId)
    .where("pushToken", "is not", null);
  query = "token" in guard ? query.where("pushToken", "=", guard.token) : query.where("pushTokenUpdatedAt", "<=", guard.notChangedSince);
  const result = await query.executeTakeFirst();
  return Number(result.numUpdatedRows) > 0;
}

export interface DeliverOptions {
  now: Date;
  provider?: PushProvider;
  signal?: AbortSignal;
}

export interface DeliverResult {
  sent: number;
  failed: number;
  skipped: number;
  retried: number;
  tokensCleared: number;
}

interface PendingRow extends NotificationRow {
  householdId: string;
  recipientMemberId: string;
  pushAttempts: number;
  userId: string | null;
  memberStatus: string;
}

interface Outcome {
  ok: number;
  retry: { retryAfterSeconds: number | null } | null;
}

/**
 * Un pase completo de entrega (`core.notifications.deliver`): toma las notificaciones con
 * `pushStatus = PENDING` cuyo reintento ya toca, comprueba que su destinatario aún las VE
 * (miembro activo con cuenta, módulo activo y con acceso) y no ha apagado el canal, envía un aviso a cada dispositivo
 * vivo con *token* de su usuario, por lotes, y deja cada una en:
 *
 *  - `SENT`: el servicio aceptó al menos un aviso (sus justificantes van a `core_push_ticket`);
 *  - `SKIPPED`: ya no hay a quién enviarlo o el destinatario ya no lo ve;
 *  - `PENDING` con un intento más y espera creciente: fallo pasajero (429, 5xx, red);
 *  - `FAILED`: rechazo definitivo, `PUSH_MAX_ATTEMPTS` agotados o más de un día de antigüedad.
 *
 * Un dispositivo que responde `DeviceNotRegistered` pierde su *token*. Con `FOGARR_PUSH=off`
 * (o sin proveedor) no hace nada.
 */
export async function deliverPendingPush(options: DeliverOptions): Promise<DeliverResult> {
  const result: DeliverResult = { sent: 0, failed: 0, skipped: 0, retried: 0, tokensCleared: 0 };
  const provider = options.provider ?? pushSettings().provider;
  if (pushSettings().mode !== "expo" || !provider) return result;
  const { now } = options;
  const root = getRootDb();

  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const rows: PendingRow[] = await root
      .selectFrom("core_notification as n")
      .innerJoin("core_member as m", (join) => join.onRef("m.householdId", "=", "n.householdId").onRef("m.id", "=", "n.recipientMemberId"))
      .select([
        "n.id",
        "n.householdId",
        "n.recipientMemberId",
        "n.type",
        "n.titleKey",
        "n.bodyKey",
        "n.params",
        "n.refModule",
        "n.refType",
        "n.refId",
        "n.readAt",
        "n.createdAt",
        "n.pushAttempts",
        "m.userId",
        "m.status as memberStatus",
      ])
      .where("n.pushStatus", "=", "PENDING")
      // Un hogar a la espera de borrarse no avisa (RF-NUC-28): si se recupera, lo que siga siendo reciente.
      .where((eb) => eb.not(eb.exists(eb.selectFrom("core_household as h").select("h.id").whereRef("h.id", "=", "n.householdId").where("h.removalDueAt", "is not", null))))
      .where((eb) => eb.or([eb("n.pushNextAttemptAt", "is", null), eb("n.pushNextAttemptAt", "<=", now)]))
      .orderBy("n.createdAt", "asc")
      .orderBy("n.id", "asc")
      .limit(DELIVER_BATCH)
      .execute();
    if (rows.length === 0) break;

    const finish = async (ids: string[], status: "SENT" | "FAILED" | "SKIPPED") => {
      if (ids.length === 0) return;
      await root.updateTable("core_notification").set({ pushStatus: status, pushNextAttemptAt: null }).where("id", "in", ids).where("pushStatus", "=", "PENDING").execute();
    };

    // Demasiado viejas, de alguien que ya no está o que ya no ven: no se envían.
    const stale = rows.filter((row) => now.getTime() - row.createdAt.getTime() > PUSH_MAX_AGE_MS);
    const fresh = rows.filter((row) => !stale.includes(row));
    const reachable = fresh.filter((row) => row.memberStatus === "ACTIVE" && row.userId !== null);
    // Quien haya silenciado el hogar o apagado el ámbito mientras esperaba, tampoco (RF-NUC-94).
    const preferencesOf = await loadPreferences(root, reachable);
    const visible = (await visibleNotifications(reachable)).filter((row) => admits(preferencesOf(row), row.type, "PUSH"));
    const visibleIds = new Set(visible.map((row) => row.id));
    const hidden = fresh.filter((row) => !visibleIds.has(row.id));
    await finish(
      stale.map((row) => row.id),
      "FAILED",
    );
    await finish(
      hidden.map((row) => row.id),
      "SKIPPED",
    );
    result.failed += stale.length;
    result.skipped += hidden.length;

    const userIds = [...new Set(visible.map((row) => row.userId as string))];
    const devices =
      userIds.length === 0
        ? []
        : await root
            .selectFrom("core_device as d")
            .innerJoin("core_user as u", "u.id", "d.userId")
            .select(["d.id", "d.userId", "d.pushToken", "d.locale", "u.locale as userLocale"])
            .where("d.userId", "in", userIds)
            .where("d.revokedAt", "is", null)
            .where("d.pushToken", "is not", null)
            .where("u.disabledAt", "is", null)
            .execute();
    const devicesOf = new Map<string, typeof devices>();
    for (const device of devices) devicesOf.set(device.userId, [...(devicesOf.get(device.userId) ?? []), device]);

    // Texto completo (solo con `FOGARR_PUSH_CONTENT=full`): por hogar e idioma.
    const full = pushSettings().content === "full";
    const fullText = new Map<string, { title: string; body: string }>();
    if (full) {
      const byHousehold = new Map<string, PendingRow[]>();
      for (const row of visible) byHousehold.set(row.householdId, [...(byHousehold.get(row.householdId) ?? []), row]);
      const locales = new Set(devices.map((device) => localeOf(device.userLocale, device.locale)));
      for (const [householdId, householdRows] of byHousehold) {
        for (const locale of locales) {
          const render = await renderNotifications(tenantDb(root, householdId), householdId, householdRows, { translate: translatorFor(locale) });
          for (const row of householdRows) {
            const { title, body } = render(row);
            fullText.set(`${row.id}:${locale}`, { title, body });
          }
        }
      }
    }

    interface Planned {
      notificationId: string;
      deviceId: string;
      message: PushMessage;
    }
    const planned: Planned[] = [];
    const nobody: string[] = [];
    for (const row of visible) {
      const targets = devicesOf.get(row.userId as string) ?? [];
      if (targets.length === 0) {
        nobody.push(row.id);
        continue;
      }
      const ref: EntityRef | null = row.refModule && row.refType && row.refId ? { moduleId: row.refModule as EntityRef["moduleId"], entityType: row.refType, entityId: row.refId } : null;
      const data = { notificationId: row.id, path: pushPathOf(row.householdId, ref) };
      for (const device of targets) {
        const locale = localeOf(device.userLocale, device.locale);
        const t = translatorFor(locale);
        const nameKey = moduleNameKeyOf(row.type);
        const generic = { title: t(nameKey ?? CORE_TITLE_KEYS[row.type] ?? "core.notifications.push.coreTitle"), body: t("core.notifications.push.genericBody") };
        // Un aviso de la cuenta nunca lleva su texto a servicios externos, tampoco con `full`.
        const text = full && !isAccountNotice(row.type) ? (fullText.get(`${row.id}:${locale}`) ?? generic) : generic;
        planned.push({ notificationId: row.id, deviceId: device.id, message: { to: device.pushToken as string, title: clip(text.title, TITLE_MAX), body: clip(text.body, BODY_MAX), data } });
      }
    }
    await finish(nobody, "SKIPPED");
    result.skipped += nobody.length;

    const outcomes = new Map<string, Outcome>();
    const outcomeOf = (id: string) => {
      let outcome = outcomes.get(id);
      if (!outcome) outcomes.set(id, (outcome = { ok: 0, retry: null }));
      return outcome;
    };
    let serviceDown = false;
    for (let start = 0; start < planned.length; start += provider.batchSize) {
      const chunk = planned.slice(start, start + provider.batchSize);
      for (const item of chunk) outcomeOf(item.notificationId);
      if (serviceDown) {
        for (const item of chunk) outcomeOf(item.notificationId).retry ??= { retryAfterSeconds: null };
        continue;
      }
      try {
        const tickets = await provider.send(
          chunk.map((item) => item.message),
          options.signal,
        );
        const accepted: { id: string; deviceId: string; createdAt: Date }[] = [];
        for (const [index, ticket] of tickets.entries()) {
          const item = chunk[index];
          if (!item) continue;
          if (ticket.ok) {
            outcomeOf(item.notificationId).ok += 1;
            accepted.push({ id: ticket.id, deviceId: item.deviceId, createdAt: now });
          } else if (ticket.error === DEVICE_NOT_REGISTERED) {
            if (await clearTokenIfUnchanged(item.deviceId, { token: item.message.to }, now)) result.tokensCleared += 1;
          } else {
            logger.warn({ job: PUSH_DELIVER_JOB, code: ticket.error }, "el servicio push ha rechazado un aviso");
          }
        }
        if (accepted.length > 0) {
          await root
            .insertInto("core_push_ticket")
            .values(accepted)
            .onConflict((conflict) => conflict.column("id").doNothing())
            .execute();
        }
      } catch (error) {
        const code = error instanceof PushHttpError ? error.code : "UNEXPECTED";
        const retryable = error instanceof PushHttpError ? error.retryable : true;
        logger.warn({ job: PUSH_DELIVER_JOB, code, retryable }, "fallo al enviar avisos push");
        for (const item of chunk) {
          const outcome = outcomeOf(item.notificationId);
          if (retryable) outcome.retry = { retryAfterSeconds: error instanceof PushHttpError ? error.retryAfterSeconds : null };
        }
        // Servicio caído o saturado: el resto del pase espera a su reintento.
        if (retryable) serviceDown = true;
      }
    }

    const sent: string[] = [];
    const failed: string[] = [];
    const rowById = new Map(visible.map((row) => [row.id, row]));
    for (const [id, outcome] of outcomes) {
      if (outcome.ok > 0) {
        sent.push(id);
        continue;
      }
      const row = rowById.get(id);
      if (outcome.retry && row) {
        const attempts = row.pushAttempts + 1;
        if (attempts >= PUSH_MAX_ATTEMPTS) {
          await root.updateTable("core_notification").set({ pushAttempts: attempts }).where("id", "=", id).where("pushStatus", "=", "PENDING").execute();
          failed.push(id);
          continue;
        }
        const waitMs = Math.max(pushRetryDelayMs(attempts), (outcome.retry.retryAfterSeconds ?? 0) * 1000);
        await root
          .updateTable("core_notification")
          .set({ pushAttempts: attempts, pushNextAttemptAt: new Date(now.getTime() + waitMs) })
          .where("id", "=", id)
          .where("pushStatus", "=", "PENDING")
          .execute();
        result.retried += 1;
        continue;
      }
      failed.push(id);
    }
    await finish(sent, "SENT");
    await finish(failed, "FAILED");
    result.sent += sent.length;
    result.failed += failed.length;
    if (serviceDown || rows.length < DELIVER_BATCH) break;
  }
  return result;
}

export interface ReceiptsResult {
  checked: number;
  tokensCleared: number;
  expired: number;
}

/**
 * Consulta los recibos de entrega (`core.notifications.receipts`, cada 15 minutos) de los
 * justificantes de más de 15 minutos. `DeviceNotRegistered` borra el *token* del dispositivo,
 * salvo que la aplicación haya registrado uno nuevo después del envío. Un justificante sin
 * recibo todavía espera a la siguiente pasada; uno de más de 24 horas se descarta.
 */
export async function checkPushReceipts(options: DeliverOptions): Promise<ReceiptsResult> {
  const result: ReceiptsResult = { checked: 0, tokensCleared: 0, expired: 0 };
  const provider = options.provider ?? pushSettings().provider;
  if (pushSettings().mode !== "expo" || !provider) return result;
  const { now } = options;
  const root = getRootDb();
  result.expired = (await root.deleteFrom("core_push_ticket").where("createdAt", "<", new Date(now.getTime() - RECEIPT_MAX_AGE_MS)).returning("id").execute()).length;

  const seen = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const tickets = await root
      .selectFrom("core_push_ticket")
      .select(["id", "deviceId", "createdAt"])
      .where("createdAt", "<=", new Date(now.getTime() - RECEIPT_DELAY_MS))
      .$if(seen.size > 0, (query) => query.where("id", "not in", [...seen]))
      .orderBy("createdAt", "asc")
      .orderBy("id", "asc")
      .limit(provider.receiptsBatchSize)
      .execute();
    if (tickets.length === 0) break;
    for (const ticket of tickets) seen.add(ticket.id);
    let receipts;
    try {
      receipts = await provider.receipts(
        tickets.map((ticket) => ticket.id),
        options.signal,
      );
    } catch (error) {
      logger.warn({ job: PUSH_RECEIPTS_JOB, code: error instanceof PushHttpError ? error.code : "UNEXPECTED" }, "no se han podido consultar los recibos push: se reintentará");
      break;
    }
    const done: string[] = [];
    for (const ticket of tickets) {
      const receipt = receipts.get(ticket.id);
      if (!receipt) continue;
      done.push(ticket.id);
      result.checked += 1;
      if (receipt.ok) continue;
      if (receipt.error === DEVICE_NOT_REGISTERED) {
        if (await clearTokenIfUnchanged(ticket.deviceId, { notChangedSince: ticket.createdAt }, now)) result.tokensCleared += 1;
      } else {
        logger.warn({ job: PUSH_RECEIPTS_JOB, code: receipt.error }, "recibo push con error");
      }
    }
    if (done.length > 0) await root.deleteFrom("core_push_ticket").where("id", "in", done).execute();
    if (tickets.length < provider.receiptsBatchSize) break;
  }
  return result;
}

// ---------------------------------------------------------------------------------------
// Aviso de prueba

/**
 * Pide un aviso de prueba a uno de MIS dispositivos (`contract.core.devices.testPush`). El
 * de otra persona no existe (404). Se envía en el trabajo `core.notifications.testPush`,
 * nunca en la petición; sus datos solo llevan el identificador del dispositivo.
 */
export async function requestTestPush(actor: Actor, deviceId: string, options: { now: Date }): Promise<{ queued: boolean }> {
  if (actor.kind !== "user" || !actor.userId) throw new NotFoundError("Dispositivo no encontrado");
  const { userId } = actor;
  if (!isPushActive()) throw new FeatureDisabledError("Las notificaciones push están desactivadas en esta instancia");
  const device = await getRootDb()
    .selectFrom("core_device")
    .select(["id", "pushToken"])
    .where("id", "=", deviceId)
    .where("userId", "=", userId)
    .where("revokedAt", "is", null)
    .executeTakeFirst();
  if (!device) throw new NotFoundError("Dispositivo no encontrado");
  if (device.pushToken === null) throw new PolicyError("PUSH_NOT_ENABLED", "Ese dispositivo no tiene los avisos activados");
  const verdict = await consumeRateLimit(`push-test:${userId}`, TEST_PUSH_RULE, options.now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados avisos de prueba", { retryAfterSeconds: verdict.retryAfterSeconds });
  const jobId = await pushSettings().enqueue(PUSH_TEST_JOB, { deviceId });
  return { queued: jobId !== null };
}

/**
 * Envía el aviso de prueba a un dispositivo (trabajo `core.notifications.testPush`). Un
 * fallo pasajero lanza: la cola lo reintenta con espera creciente.
 */
export async function sendTestPush(deviceId: string, options: DeliverOptions): Promise<"sent" | "skipped" | "rejected"> {
  const provider = options.provider ?? pushSettings().provider;
  if (pushSettings().mode !== "expo" || !provider) return "skipped";
  const { now } = options;
  const root = getRootDb();
  const device = await root
    .selectFrom("core_device as d")
    .innerJoin("core_user as u", "u.id", "d.userId")
    .select(["d.id", "d.pushToken", "d.locale", "u.locale as userLocale"])
    .where("d.id", "=", deviceId)
    .where("d.revokedAt", "is", null)
    .where("d.pushToken", "is not", null)
    .where("u.disabledAt", "is", null)
    .executeTakeFirst();
  if (!device?.pushToken) return "skipped";
  const t = translatorFor(localeOf(device.userLocale, device.locale));
  const [ticket] = await provider.send([{ to: device.pushToken, title: t("core.notifications.push.testTitle"), body: t("core.notifications.push.testBody"), data: {} }], options.signal);
  if (ticket?.ok) {
    await root
      .insertInto("core_push_ticket")
      .values({ id: ticket.id, deviceId: device.id, createdAt: now })
      .onConflict((conflict) => conflict.column("id").doNothing())
      .execute();
    return "sent";
  }
  if (ticket?.error === DEVICE_NOT_REGISTERED) await clearTokenIfUnchanged(device.id, { token: device.pushToken }, now);
  else logger.warn({ job: PUSH_TEST_JOB, code: ticket?.error ?? "UNKNOWN" }, "el servicio push ha rechazado el aviso de prueba");
  return "rejected";
}

// ---------------------------------------------------------------------------------------
// Trabajos

/** `core.notifications.deliver`: tras cada `notify()` con algo que entregar y, de respaldo, cada minuto. */
export const pushDeliverJob: JobDef = defineJob({
  name: PUSH_DELIVER_JOB,
  cron: "* * * * *",
  // Un fallo del servicio no se reintenta aquí: cada notificación lleva su propio reintento.
  retryLimit: 0,
  expireInSeconds: 300,
  handler: async () => async (_payload, run) => {
    const result = await deliverPendingPush({ now: run.now, signal: run.signal });
    if (result.sent + result.failed + result.retried + result.skipped > 0) logger.info({ job: PUSH_DELIVER_JOB, ...result }, "entrega push");
  },
});

/** `core.notifications.receipts`: cada 15 minutos. */
export const pushReceiptsJob: JobDef = defineJob({
  name: PUSH_RECEIPTS_JOB,
  cron: "*/15 * * * *",
  retryLimit: 0,
  expireInSeconds: 300,
  handler: async () => async (_payload, run) => {
    const result = await checkPushReceipts({ now: run.now, signal: run.signal });
    if (result.checked + result.expired > 0) logger.info({ job: PUSH_RECEIPTS_JOB, ...result }, "recibos push consultados");
  },
});

/** `core.notifications.testPush`: un aviso de prueba; reintentos de la cola ante fallos pasajeros. */
export const pushTestJob: JobDef = defineJob({
  name: PUSH_TEST_JOB,
  retryLimit: 3,
  retryDelaySeconds: 30,
  expireInSeconds: 120,
  handler: async () => async (payload, run) => {
    const deviceId = typeof payload === "object" && payload !== null ? (payload as { deviceId?: unknown }).deviceId : undefined;
    if (typeof deviceId !== "string") return;
    try {
      await sendTestPush(deviceId, { now: run.now, signal: run.signal });
    } catch (error) {
      if (error instanceof PushHttpError && !error.retryable) {
        logger.warn({ job: PUSH_TEST_JOB, code: error.code }, "el servicio push ha rechazado el aviso de prueba");
        return;
      }
      // El mensaje de la excepción no lleva contenido (código de `PushHttpError`).
      throw error instanceof PushHttpError ? new Error(`servicio push: ${error.code}`) : error;
    }
  },
});

/** Trabajos del canal `PUSH`: solo con `FOGARR_PUSH=expo` (con `off` no existen ni se programan). */
export function pushJobs(mode: "expo" | "off"): JobDef[] {
  return mode === "expo" ? [pushDeliverJob, pushReceiptsJob, pushTestJob] : [];
}
