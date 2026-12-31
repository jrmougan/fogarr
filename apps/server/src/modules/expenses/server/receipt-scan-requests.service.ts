import { DEFAULT_LOCALE, isLocale } from "@fogarr/core/i18n";
import { NotFoundError, RateLimitedError, type EntityRef } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { PendingReceiptReview } from "@fogarr/module-expenses/domain/types";
import { openStreamForJob } from "@/core/attachments";
import { instantFromDb, type TenantDb } from "@/core/db";
import { emit, type EventSource } from "@/core/events";
import { logger, type EventDelivery, type EventHandler, type HouseholdContext } from "@/core/kernel";
import { cancelPendingDelivery, notifyFrom } from "@/core/notifications";
import { requirePermission } from "@/core/permissions";
import { noticeDescription } from "./notice-description";
import { loadEffectiveCategories } from "./categories.service";
import { lockExpense } from "./expenses.repo";
import { configuredProviders } from "./ocr/providers";
import { consumeScanQuota, readTicket, saveScan, scanUserKey, type TicketReading } from "./receipt-scans.service";

// Lectura EN SEGUNDO PLANO del ticket que llega por la cola de la aplicación (RF-GAS-75 CA2;
// docs/spec/02-gastos.md, apartado 6.6; docs/cambios/2026-12-10-gastos-ocr-al-volver.md).
//
// 1. `setReceipt` con `scanInBackground` (la foto se hizo sin conexión) crea una petición
//    (`expenses_receipt_scan_request`) y emite `expenses.receiptScan.requested` en SU
//    transacción. Si el OCR no está configurado o ese adjunto ya se leyó, no hace nada.
// 2. Gastos consume su propio evento: el bus lo entrega como trabajo de la cola
//    (`event.expenses.receiptScan.requested.expenses`, con sus reintentos), nunca dentro de
//    la petición. El manejador NO tiene `HouseholdContext` (docs/decisiones/0012): actúa sobre
//    el cliente acotado del hogar y comprueba él mismo sus reglas.
// 3. La lectura es la MISMA que la síncrona (`readTicket`, `saveScan`, la cuota por usuario y
//    por hogar) y queda como propuesta: no cambia el gasto. Se avisa a quien hizo la foto,
//    dentro de la transacción que guarda la lectura, una sola vez (`dedupeKey`).
// 4. La revisión la cierra guardar el gasto con esa lectura (`attachScan`) o descartarla.
//
// Privacidad: al proveedor solo va la imagen y las claves de las categorías (como en la
// lectura síncrona). Del trabajo solo se registran identificadores y resultados, nunca el
// contenido del ticket, importes ni nombres.

export const SCAN_REQUESTED_EVENT = "expenses.receiptScan.requested";
/** Una petición que lleva más de esto «leyendo» se da por abandonada (proceso caído) y se reclama. */
export const STALE_CLAIM_MS = 120_000;

type SkipReason = "RECEIPT_REPLACED" | "REQUESTER_GONE" | "OCR_NOT_CONFIGURED" | "RATE_LIMITED" | "ATTACHMENT_MISSING" | "HOUSEHOLD_NOT_ACTIVE";

/** Qué hizo el manejador con una petición (para las pruebas y el registro). */
export type ScanRequestOutcome = "read" | "failed" | `skipped:${SkipReason}` | "gone" | "already";

const expenseRef = (expenseId: string): EntityRef => ({ moduleId: "expenses", entityType: "expense", entityId: expenseId });
const reviewRef = (expenseId: string): EntityRef => ({ moduleId: "expenses", entityType: "receiptReview", entityId: expenseId });

/** La revisión solo tiene sentido si la lectura trajo algo. */
const REVIEWABLE = ["SUCCEEDED", "PARTIAL"] as const;

/** Otra ejecución está leyendo ESTA petición: la cola lo reintentará más tarde. */
export class ScanRequestBusyError extends Error {
  constructor() {
    super("La lectura de este ticket ya está en curso");
    this.name = "ScanRequestBusyError";
  }
}

// ---------------------------------------------------------------------------------------
// 1. Pedirla (dentro de la transacción de `setReceipt`)

/**
 * Pide leer en segundo plano el ticket recién vinculado a un gasto. Va DENTRO de la
 * transacción que lo vincula. No hace nada si la instancia no lee tickets o si ese adjunto
 * ya tiene una lectura (se leyó antes de guardar). Una por gasto y adjunto: repetirla no
 * crea otra ni emite otra vez.
 */
export async function requestBackgroundScan(ctx: HouseholdContext, tx: TenantDb, expenseId: string, attachmentId: string): Promise<void> {
  if (configuredProviders().length === 0) return;
  const read = await tx.selectFrom("expenses_receipt_scan").select("id").where("attachmentId", "=", attachmentId).limit(1).executeTakeFirst();
  if (read) return;
  const inserted = await tx
    .insertInto("expenses_receipt_scan_request")
    .values({ id: createId(), expenseId, attachmentId, requestedByMemberId: ctx.member.id, status: "PENDING", createdAt: ctx.now, updatedAt: ctx.now })
    .onConflict((conflict) => conflict.columns(["householdId", "expenseId", "attachmentId"]).doNothing())
    .returning("id")
    .executeTakeFirst();
  if (inserted) await emit(ctx, SCAN_REQUESTED_EVENT, { requestId: inserted.id }, { tx });
}

/**
 * Al activar el módulo (RF-GAS-75 CA7): vuelve a pedir las lecturas sin terminar, cuya entrega el bus
 * descartó mientras estaba desactivado. No lee nada aquí: lo hace el trabajo, con sus reglas de
 * siempre. Si la entrega original seguía viva, la segunda encuentra la petición cerrada.
 */
export async function resumeScanRequests(ctx: HouseholdContext): Promise<void> {
  const waiting = await ctx.db.selectFrom("expenses_receipt_scan_request").select("id").where("status", "in", ["PENDING", "READING"]).orderBy("createdAt").orderBy("id").execute();
  for (const { id } of waiting) await emit(ctx, SCAN_REQUESTED_EVENT, { requestId: id });
}

// ---------------------------------------------------------------------------------------
// 2. Atenderla (trabajo de la cola)

interface Source {
  householdId: string;
  db: TenantDb;
  now: Date;
  actor: EventSource["actor"];
}

function findRequest(db: TenantDb, requestId: string) {
  return db
    .selectFrom("expenses_receipt_scan_request")
    .select(["id", "expenseId", "attachmentId", "requestedByMemberId", "status", "claimedAt"])
    .where("id", "=", requestId)
    .executeTakeFirst();
}

async function skip(db: TenantDb, requestId: string, reason: SkipReason, now: Date): Promise<ScanRequestOutcome> {
  await db
    .updateTable("expenses_receipt_scan_request")
    .set({ status: "SKIPPED", skipReason: reason, claimedAt: null, updatedAt: now })
    .where("id", "=", requestId)
    .where("status", "in", ["PENDING", "READING"])
    .execute();
  return `skipped:${reason}`;
}

/** «Ticket listo para revisar» o «No se ha podido leer el ticket», a quien hizo la foto, una vez. */
async function notifyOutcome(source: Source, tx: TenantDb, request: { id: string; expenseId: string; memberId: string }, ready: boolean, description: string): Promise<void> {
  const kind = ready ? "ready" : "failed";
  await notifyFrom(
    { householdId: source.householdId, db: tx, actorMemberId: null, now: source.now },
    {
      type: `expenses.receiptScan.${kind}`,
      recipients: [request.memberId],
      titleKey: `expenses.notifications.receiptScan${ready ? "Ready" : "Failed"}.title`,
      bodyKey: `expenses.notifications.receiptScan${ready ? "Ready" : "Failed"}.body`,
      // Solo la descripción que escribió el usuario: ni el comercio leído, ni líneas, ni importes.
      params: { description: noticeDescription(description) },
      // Lista: abre la revisión. Fallida: el detalle, donde sigue «Leer ticket».
      ref: ready ? reviewRef(request.expenseId) : expenseRef(request.expenseId),
      dedupeKey: `expenses.receiptScanRequest:${request.id}`,
    },
  );
}

/**
 * Atiende una petición. Idempotente: la entrega es «al menos una vez». Una petición ya
 * cerrada no hace nada; una que otra ejecución está leyendo lanza `ScanRequestBusyError`
 * para que la cola la reintente (y entonces la encuentre cerrada).
 */
export async function processScanRequest(source: Source, requestId: string): Promise<ScanRequestOutcome> {
  const { db, now } = source;
  const request = await findRequest(db, requestId);
  // El gasto se borró (la petición cae en cascada con él): no hay a quién avisar.
  if (!request) return "gone";
  if (request.status === "DONE" || request.status === "SKIPPED") return "already";
  const staleBefore = new Date(now.getTime() - STALE_CLAIM_MS);
  if (request.status === "READING" && request.claimedAt && Date.parse(instantFromDb(request.claimedAt)) > staleBefore.getTime()) throw new ScanRequestBusyError();

  const household = await db.selectFrom("core_household").select(["status", "locale", "timezone"]).executeTakeFirst();
  if (!household || household.status !== "ACTIVE") return skip(db, request.id, "HOUSEHOLD_NOT_ACTIVE", now);
  const providers = configuredProviders();
  if (providers.length === 0) return skip(db, request.id, "OCR_NOT_CONFIGURED", now);
  const expense = await db.selectFrom("expenses_expense").select(["id", "receiptAttachmentId"]).where("id", "=", request.expenseId).executeTakeFirst();
  if (!expense) return "gone";
  if (expense.receiptAttachmentId !== request.attachmentId) return skip(db, request.id, "RECEIPT_REPLACED", now);
  const member = request.requestedByMemberId
    ? await db.selectFrom("core_member").select(["id", "userId"]).where("id", "=", request.requestedByMemberId).where("status", "=", "ACTIVE").where("userId", "is not", null).executeTakeFirst()
    : undefined;
  if (!member) return skip(db, request.id, "REQUESTER_GONE", now);

  // Reclamarla: solo una ejecución lee cada petición.
  const claimed = await db
    .updateTable("expenses_receipt_scan_request")
    .set((eb) => ({ status: "READING", claimedAt: now, attempts: eb("attempts", "+", 1), updatedAt: now }))
    .where("id", "=", request.id)
    .where((eb) => eb.or([eb("status", "=", "PENDING"), eb.and([eb("status", "=", "READING"), eb("claimedAt", "<", staleBefore)])]))
    .executeTakeFirst();
  if (Number(claimed.numUpdatedRows) === 0) throw new ScanRequestBusyError();

  try {
    return await readAndSave(source, { id: request.id, expenseId: request.expenseId, attachmentId: request.attachmentId, member }, providers, {
      locale: isLocale(household.locale) ? household.locale : DEFAULT_LOCALE,
      timezone: household.timezone,
    });
  } catch (error) {
    // Se suelta para que el reintento de la cola la reclame al momento.
    await db
      .updateTable("expenses_receipt_scan_request")
      .set({ status: "PENDING", claimedAt: null, updatedAt: now })
      .where("id", "=", request.id)
      .where("status", "=", "READING")
      .execute()
      .catch(() => undefined);
    throw error;
  }
}

async function readAndSave(
  source: Source,
  request: { id: string; expenseId: string; attachmentId: string; member: { id: string; userId: string | null } },
  providers: ReturnType<typeof configuredProviders>,
  household: { locale: HouseholdContext["household"]["locale"]; timezone: string },
): Promise<ScanRequestOutcome> {
  const { db, now } = source;
  let webp: Buffer;
  try {
    // Solo el adjunto que sigue enlazado a ESTE gasto como ticket.
    const opened = await openStreamForJob(source, request.attachmentId, expenseRef(request.expenseId), "receipt");
    if (opened.mimeType !== "image/webp") return skip(db, request.id, "ATTACHMENT_MISSING", now);
    webp = Buffer.from(await opened.blob.arrayBuffer());
  } catch (error) {
    if (error instanceof NotFoundError) return skip(db, request.id, "ATTACHMENT_MISSING", now);
    throw error;
  }
  const categoryKeys = (await loadEffectiveCategories(db)).map((category) => category.key);

  let reading: TicketReading | null = null;
  try {
    await consumeScanQuota({ userKey: scanUserKey(request.member), householdId: source.householdId, now });
    reading = await readTicket({ providers, webp, categoryKeys, household, now });
  } catch (error) {
    if (!(error instanceof RateLimitedError)) throw error;
  }

  return db.transaction(async (tx) => {
    // El gasto pudo cambiar mientras se leía: se bloquea y se vuelve a mirar.
    if (!(await lockExpense(tx, request.expenseId))) return "gone";
    const expense = await tx.selectFrom("expenses_expense").select(["receiptAttachmentId", "description"]).where("id", "=", request.expenseId).executeTakeFirst();
    const current = await tx.selectFrom("expenses_receipt_scan_request").select("status").where("id", "=", request.id).forUpdate().executeTakeFirst();
    if (!expense || !current) return "gone";
    if (current.status !== "READING") return "already";
    if (expense.receiptAttachmentId !== request.attachmentId) return skip(tx, request.id, "RECEIPT_REPLACED", now);
    const recipient = { id: request.id, expenseId: request.expenseId, memberId: request.member.id };

    if (reading === null) {
      // Cuota agotada (RF-GAS-29): no se reintenta; se avisa de que no se pudo leer.
      await skip(tx, request.id, "RATE_LIMITED", now);
      await notifyOutcome(source, tx, recipient, false, expense.description);
      return "skipped:RATE_LIMITED";
    }
    const scanId = createId();
    await saveScan({ householdId: source.householdId, db: tx, actor: source.actor, now }, { id: scanId, attachmentId: request.attachmentId, reading, createdByMemberId: request.member.id });
    await tx.updateTable("expenses_receipt_scan_request").set({ status: "DONE", scanId, claimedAt: null, updatedAt: now }).where("id", "=", request.id).execute();
    const ready = reading.outcome.ok && (REVIEWABLE as readonly string[]).includes(reading.outcome.status);
    await notifyOutcome(source, tx, recipient, ready, expense.description);
    return ready ? "read" : "failed";
  });
}

/** Suscriptor de `expenses.receiptScan.requested` (`manifest.consumes`, modo `job`). */
export const onReceiptScanRequested: EventHandler = async (delivery: EventDelivery) => {
  const requestId = (delivery.payload as { requestId?: unknown } | null)?.requestId;
  if (typeof requestId !== "string") return;
  const outcome = await processScanRequest({ householdId: delivery.householdId, db: delivery.db, now: delivery.now, actor: delivery.actor }, requestId);
  logger.info({ job: "expenses.receiptScan.requested", householdId: delivery.householdId, requestId, outcome }, "ticket leído en segundo plano");
};

// ---------------------------------------------------------------------------------------
// 3. Revisarla

/**
 * La lectura en segundo plano que el miembro tiene pendiente de revisar en ESTE gasto, o
 * `null`. Solo la de quien hizo la foto, solo si leyó algo y solo mientras ese adjunto siga
 * siendo el ticket del gasto.
 */
export async function pendingReviewFor(ctx: HouseholdContext, db: TenantDb, expense: { id: string; receiptAttachmentId: string | null }): Promise<PendingReceiptReview | null> {
  if (!expense.receiptAttachmentId) return null;
  const request = await db
    .selectFrom("expenses_receipt_scan_request")
    .select(["scanId"])
    .where("expenseId", "=", expense.id)
    .where("attachmentId", "=", expense.receiptAttachmentId)
    .where("requestedByMemberId", "=", ctx.member.id)
    .where("status", "=", "DONE")
    .where("reviewedAt", "is", null)
    .where("scanId", "is not", null)
    .executeTakeFirst();
  if (!request?.scanId) return null;
  const scan = await db
    .selectFrom("expenses_receipt_scan")
    .select(["id", "status", "createdAt"])
    .where("id", "=", request.scanId)
    .where("status", "in", [...REVIEWABLE])
    .executeTakeFirst();
  return scan ? { scanId: scan.id, status: scan.status, createdAt: instantFromDb(scan.createdAt) } : null;
}

/** Cierra la revisión de esa lectura (se guardó el gasto con ella). Dentro de la transacción del guardado. */
export async function closeReview(tx: TenantDb, scanId: string, now: Date): Promise<void> {
  const closed = await tx
    .updateTable("expenses_receipt_scan_request")
    .set({ reviewedAt: now, updatedAt: now })
    .where("scanId", "=", scanId)
    .where("reviewedAt", "is", null)
    .returning("expenseId")
    .execute();
  for (const { expenseId } of closed) await cancelPendingDelivery(tx, { types: ["expenses.receiptScan.ready"], ref: reviewRef(expenseId) });
}

/**
 * «Descartar» (RF-GAS-75 CA2): el gasto deja de enseñar «Ticket leído: revisar». Repetible.
 * Solo quien hizo la foto; para cualquier otro la lectura no existe (404).
 */
export async function dismissReview(ctx: HouseholdContext, input: { scanId: string }): Promise<{ id: string }> {
  requirePermission(ctx, "expenses.receipt.scan");
  const request = await ctx.db
    .selectFrom("expenses_receipt_scan_request")
    .select(["id", "reviewedAt"])
    .where("scanId", "=", input.scanId)
    .where("requestedByMemberId", "=", ctx.member.id)
    .executeTakeFirst();
  if (!request) throw new NotFoundError("Lectura no encontrada");
  if (request.reviewedAt === null) await ctx.db.transaction((tx) => closeReview(tx, input.scanId, ctx.now));
  return { id: input.scanId };
}
