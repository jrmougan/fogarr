import { ConflictError, NotFoundError, PolicyError, RateLimitedError, roleAtLeast } from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { createId, isClientId } from "@fogarr/core/lib/ids";
import { latestExpenseDate } from "@fogarr/module-expenses/domain/policy";
import { MAX_RESPONSE_CHARS, type ScanResult } from "@fogarr/module-expenses/domain/receipt-scan";
import type { OcrStatus, ReceiptScan, ReceiptScanInput } from "@fogarr/module-expenses/domain/types";
import { getAttachment, openStream } from "@/core/attachments";
import { ocrConfig } from "@/core/config";
import { instantFromDb, jsonb, type TenantDb } from "@/core/db";
import { emitFrom, type EventSource } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { consumeRateLimit } from "@/core/rate-limit";
import { loadEffectiveCategories } from "./categories.service";
import { ExpenseInputError, isUniqueViolation, requireActiveHousehold } from "./errors";
import { OcrCancelledError, runOcrChain, type ChainOutcome } from "./ocr/chain";
import { imageSource } from "./ocr/image";
import { receiptPrompt } from "./ocr/prompt";
import { configuredProviders } from "./ocr/providers";
import { reportDegradedOcr } from "./receipt-scan-health";

// Lecturas de tickets por OCR (docs/spec/02-gastos.md, apartados 3.3 y 5.4).
//
// Una lectura es una PROPUESTA: no crea ni cambia ningún gasto. El gasto solo existe cuando
// el usuario la revisa y guarda (RF-GAS-24); un escaneo abandonado no deja enlaces, y su
// adjunto sin enlazar lo purga el núcleo a las 24 h (RF-GAS-21 CA3).
//
// Privacidad: al proveedor solo se le envía la imagen de un adjunto de ESTE hogar que el
// miembro puede ver, el prompt y las CLAVES de las categorías del hogar. Ni nombres, ni
// identificadores, ni nada del hogar. Aquí no se registra nada del ticket.

const IMAGE_TYPE = "image/webp";
/** Días que se conserva la respuesta original del modelo (RF-GAS-30). */
export const RAW_RESPONSE_DAYS = 30;

/** Estado del OCR de la instancia, sin secretos (RF-GAS-31). */
export function getOcrStatus(ctx: HouseholdContext): OcrStatus {
  requirePermission(ctx, "expenses.expense.read");
  const providers = configuredProviders().map((provider) => provider.id);
  return { enabled: providers.length > 0, providers };
}

type ScanRow = Awaited<ReturnType<typeof findScan>> & {};

function findScan(db: TenantDb, id: string) {
  return db
    .selectFrom("expenses_receipt_scan")
    .select(["id", "attachmentId", "expenseId", "status", "failureCode", "provider", "model", "result", "createdByMemberId", "createdAt"])
    .where("id", "=", id)
    .executeTakeFirst();
}

function toScan(row: ScanRow, categoryIdByKey: ReadonlyMap<string, string>): ReceiptScan {
  const result = row.result as unknown as ScanResult | null;
  return {
    id: row.id,
    attachmentId: row.attachmentId,
    status: row.status,
    failureCode: row.failureCode,
    provider: row.provider,
    model: row.model,
    store: result?.store ?? null,
    date: result?.date ?? null,
    suggestedCategoryId: result?.categoryKey ? (categoryIdByKey.get(result.categoryKey) ?? null) : null,
    lines: result?.lines ?? [],
    totalCents: result?.totalCents ?? 0,
    linesTotalCents: result?.linesTotalCents ?? 0,
    mismatchCents: result?.mismatchCents ?? 0,
    createdAt: instantFromDb(row.createdAt),
  };
}

async function categoryIds(db: TenantDb): Promise<Map<string, string>> {
  return new Map((await loadEffectiveCategories(db)).map((category) => [category.key, category.id]));
}

/** Una lectura la ve quien la lanzó y los administradores; para el resto no existe (404). */
function canSeeScan(ctx: HouseholdContext, row: ScanRow): boolean {
  return row.createdByMemberId === ctx.member.id || roleAtLeast(ctx.member.role, "ADMIN");
}

export async function getScan(ctx: HouseholdContext, input: { scanId: string }): Promise<ReceiptScan> {
  requirePermission(ctx, "expenses.receipt.scan");
  const row = await findScan(ctx.db, input.scanId);
  if (!row || !canSeeScan(ctx, row)) throw new NotFoundError("Lectura no encontrada");
  return toScan(row, await categoryIds(ctx.db));
}

/**
 * Límites de uso (RF-GAS-29), con los contadores persistentes del núcleo: por usuario y por
 * hogar. Se consumen justo antes de llamar a un proveedor (CA2): una petición rechazada
 * antes (adjunto ajeno, no es una imagen, OCR sin configurar) no gasta cuota. Los comparten
 * la lectura síncrona y la de segundo plano (`receipt-scan-requests.service.ts`).
 */
export async function consumeScanQuota(who: { userKey: string; householdId: string; now: Date }): Promise<void> {
  const config = ocrConfig();
  const user = await consumeRateLimit(`expenses-ocr:user:${who.userKey}`, config.userLimit, who.now);
  if (!user.allowed) throw new RateLimitedError("Demasiadas lecturas de tickets", { retryAfterSeconds: user.retryAfterSeconds, scope: "user" });
  const household = await consumeRateLimit(`expenses-ocr:household:${who.householdId}`, config.householdLimit, who.now);
  if (!household.allowed) throw new RateLimitedError("Demasiadas lecturas de tickets", { retryAfterSeconds: household.retryAfterSeconds, scope: "household" });
}

/** Clave de la cuota por usuario: su cuenta o, sin ella, el miembro. */
export const scanUserKey = (member: { id: string; userId: string | null }): string => member.userId ?? `member:${member.id}`;

export interface TicketReading {
  outcome: ChainOutcome;
  durationMs: number;
}

/**
 * Lee la imagen (ya en WebP) con la cadena de proveedores configurada. No toca la base de
 * datos ni la cuota: lo hace quien llama, antes y después.
 */
export async function readTicket(input: {
  providers: ReturnType<typeof configuredProviders>;
  webp: Buffer;
  categoryKeys: string[];
  household: { locale: HouseholdContext["household"]["locale"]; timezone: string };
  now: Date;
  signal?: AbortSignal | undefined;
}): Promise<TicketReading> {
  const config = ocrConfig();
  const startedAt = performance.now();
  const outcome = await runOcrChain({
    providers: input.providers,
    imageFor: imageSource(input.webp),
    imageFormat: config.imageFormat,
    prompt: receiptPrompt(input.household.locale, input.categoryKeys),
    categoryKeys: input.categoryKeys,
    latestDate: latestExpenseDate(todayIn(input.household.timezone, input.now)),
    timeoutMs: config.timeoutMs,
    signal: input.signal,
  });
  return { outcome, durationMs: Math.round(performance.now() - startedAt) };
}

/**
 * Guarda una lectura DENTRO de una transacción y emite `expenses.receiptScan.completed` (sin
 * auditoría y sin contenido). Purga antes la respuesta original de las lecturas viejas del
 * hogar (RF-GAS-30) y avisa después si el primer proveedor lleva varios fallos seguidos (CA2).
 */
export async function saveScan(
  source: EventSource,
  scan: { id: string; attachmentId: string; reading: TicketReading; createdByMemberId: string | null },
): Promise<void> {
  const { outcome, durationMs } = scan.reading;
  const tx = source.db;
  await purgeRawResponses(tx, source.now);
  await tx
    .insertInto("expenses_receipt_scan")
    .values({
      id: scan.id,
      attachmentId: scan.attachmentId,
      status: outcome.ok ? outcome.status : "FAILED",
      failureCode: outcome.ok ? null : outcome.failureCode,
      provider: outcome.ok ? outcome.provider : null,
      model: outcome.ok ? outcome.model : null,
      attempts: jsonb(outcome.attempts),
      durationMs,
      result: outcome.ok ? jsonb(outcome.result) : null,
      rawResponse: outcome.ok ? outcome.rawResponse.slice(0, MAX_RESPONSE_CHARS) : null,
      createdByMemberId: scan.createdByMemberId,
      createdAt: source.now,
      updatedAt: source.now,
    })
    .execute();
  // Sin auditoría y sin contenido: solo qué lectura, cómo acabó y con qué proveedor.
  await emitFrom(source, "expenses.receiptScan.completed", { scanId: scan.id, status: outcome.ok ? outcome.status : "FAILED", provider: outcome.ok ? outcome.provider : null });
  await reportDegradedOcr(source, outcome.attempts);
}

/**
 * Anula la respuesta original de las lecturas de ESTE hogar con más de 30 días (RF-GAS-30).
 * La llaman el trabajo diario `expenses.receiptScans.purge` y, además, cada lectura.
 */
export async function purgeRawResponses(db: TenantDb, now: Date): Promise<void> {
  const limit = new Date(now.getTime() - RAW_RESPONSE_DAYS * 86_400_000);
  await db.updateTable("expenses_receipt_scan").set({ rawResponse: null, updatedAt: now }).where("rawResponse", "is not", null).where("createdAt", "<", limit).execute();
}

/**
 * Lee un ticket ya subido como adjunto (RF-GAS-22). Síncrono: espera a la cadena de
 * proveedores (hasta 55 s) y devuelve el escaneo TAMBIÉN si todos fallan (`FAILED`).
 *
 * Orden de las comprobaciones: permiso → estado del hogar → identificador → adjunto de este
 * hogar y visible (404) → es una imagen (422) → hay proveedores (409) → cuota (429) →
 * proveedores. Reenviar con el mismo `id` devuelve la lectura existente sin llamar a nadie.
 */
export async function scanReceipt(ctx: HouseholdContext, input: ReceiptScanInput, options: { signal?: AbortSignal | undefined } = {}): Promise<ReceiptScan> {
  requirePermission(ctx, "expenses.receipt.scan");
  requireActiveHousehold(ctx);
  if (input.id !== undefined && !isClientId(input.id)) throw new ExpenseInputError("INVALID_ID", "El identificador de cliente no es un cuid2");

  const existing = async (): Promise<ReceiptScan | null> => {
    if (input.id === undefined) return null;
    const row = await findScan(ctx.db, input.id);
    if (!row) return null;
    if (row.attachmentId !== input.attachmentId || !canSeeScan(ctx, row)) throw new ConflictError("Ya existe una lectura con ese identificador", { reason: "scan-id-reused" });
    return toScan(row, await categoryIds(ctx.db));
  };
  const repeated = await existing();
  if (repeated) return repeated;

  // 404 si el adjunto es de otro hogar, está borrado o el miembro no puede verlo.
  const attachment = await getAttachment(ctx, input.attachmentId);
  if (attachment.mimeType !== IMAGE_TYPE) throw new ExpenseInputError("ATTACHMENT_NOT_IMAGE", "El adjunto no es una imagen");
  const providers = configuredProviders();
  if (providers.length === 0) throw new PolicyError("OCR_NOT_CONFIGURED", "La lectura de tickets no está configurada");

  const categories = await loadEffectiveCategories(ctx.db);
  const categoryKeys = categories.map((category) => category.key);
  const opened = await openStream(ctx, input.attachmentId);
  const webp = Buffer.from(await opened.blob.arrayBuffer());

  await consumeScanQuota({ userKey: ctx.actor.userId ?? `member:${ctx.member.id}`, householdId: ctx.householdId, now: ctx.now });

  let reading: TicketReading;
  try {
    reading = await readTicket({ providers, webp, categoryKeys, household: ctx.household, now: ctx.now, signal: options.signal });
  } catch (error) {
    // El cliente cerró la pantalla (RF-GAS-28 CA3): no se guarda nada.
    if (error instanceof OcrCancelledError) throw new PolicyError("SCAN_CANCELLED", "Lectura cancelada");
    throw error;
  }

  const id = input.id ?? createId();
  try {
    await ctx.db.transaction(async (tx) => {
      await saveScan(
        { householdId: ctx.householdId, db: tx, actor: { kind: ctx.actor.kind, memberId: ctx.member.id }, now: ctx.now },
        { id, attachmentId: input.attachmentId, reading, createdByMemberId: ctx.member.id },
      );
    });
  } catch (error) {
    // Dos envíos simultáneos con el mismo `id` de cliente: vale la lectura que ganó.
    if (!isUniqueViolation(error, "expenses_receipt_scan_pkey")) throw error;
    const winner = await existing();
    if (winner) return winner;
    throw new ConflictError("Ese identificador ya está en uso", { reason: "scan-id-reused" });
  }
  const row = await findScan(ctx.db, id);
  if (!row) throw new Error("La lectura recién escrita no aparece");
  return toScan(row, new Map(categories.map((category) => [category.key, category.id])));
}
