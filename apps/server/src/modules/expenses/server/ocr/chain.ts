import { parseScanResponse, receiptJsonSchema, type ScanResult } from "@fogarr/module-expenses/domain/receipt-scan";
import type { ExpenseReceiptScanFailure } from "@fogarr/module-expenses/domain/types";
import { logger } from "@/core/kernel";
import { OcrProviderError, type OcrFailureCode, type ReceiptOcrProvider } from "./provider";

// Cadena de proveedores (docs/spec/02-gastos.md, RF-GAS-22): se prueban en orden y se pasa
// al siguiente ante CUALQUIER fallo (error HTTP, tiempo agotado, respuesta vacía, JSON no
// reparable, forma no válida, «total sin líneas»). Si el primero responde bien, no se llama
// al segundo.
//
// Lo que se registra de un fallo (CA4): proveedor, modelo, código, estado HTTP, duración y,
// SOLO si el proveedor respondió con un error HTTP, 300 caracteres saneados del cuerpo de
// ese error. Nunca la respuesta de un 2xx (es el ticket), el prompt, la imagen ni la clave.

/** Tiempo total de una lectura: por debajo de los 60 s que esperan los clientes y de la reserva de idempotencia. */
export const OCR_TOTAL_BUDGET_MS = 55_000;

/** Un intento, tal como se guarda en `expenses_receipt_scan.attempts`: sin contenido del ticket. */
export interface OcrAttempt {
  provider: string;
  model: string;
  ok: boolean;
  code: OcrFailureCode | null;
  durationMs: number;
}

export type ChainOutcome =
  | { ok: true; status: "SUCCEEDED" | "PARTIAL" | "EMPTY"; provider: string; model: string; result: ScanResult; rawResponse: string; attempts: OcrAttempt[] }
  | { ok: false; failureCode: ExpenseReceiptScanFailure; attempts: OcrAttempt[] };

/** La petición del cliente se canceló: no hay a quién responder y no se prueba otro proveedor. */
export class OcrCancelledError extends Error {
  constructor() {
    super("Lectura cancelada por el cliente");
    this.name = "OcrCancelledError";
  }
}

export interface ChainInput {
  providers: readonly ReceiptOcrProvider[];
  /** Bytes de la imagen en el formato pedido; se convierte una sola vez por formato. */
  imageFor(format: "webp" | "jpeg"): Promise<Buffer>;
  /** Formato forzado para todos (`FOGARR_OCR_IMAGE_FORMAT`) o `null`. */
  imageFormat: "webp" | "jpeg" | null;
  prompt: string;
  categoryKeys: readonly string[];
  latestDate: string;
  /** Tiempo máximo de CADA proveedor. */
  timeoutMs: number;
  totalBudgetMs?: number;
  /** Cancelación del cliente. */
  signal?: AbortSignal | undefined;
  /** Reloj monótono en milisegundos (inyectable en pruebas). */
  clock?: () => number;
}

const MIME = { webp: "image/webp", jpeg: "image/jpeg" } as const;

function failureOf(attempts: readonly OcrAttempt[]): ExpenseReceiptScanFailure {
  const last = attempts.at(-1)?.code ?? null;
  if (last === "TIMEOUT") return "TIMEOUT";
  if (last === "EMPTY_RESPONSE" || last === "TOO_LARGE" || last === "INVALID_JSON" || last === "INVALID_SHAPE" || last === "TOTAL_WITHOUT_LINES" || last === "INVALID_ENVELOPE" || last === "RESPONSE_TOO_LARGE") {
    return "INVALID_RESPONSE";
  }
  return "PROVIDER_ERROR";
}

export async function runOcrChain(input: ChainInput): Promise<ChainOutcome> {
  const clock = input.clock ?? (() => performance.now());
  const startedAt = clock();
  const budget = input.totalBudgetMs ?? OCR_TOTAL_BUDGET_MS;
  const schema = receiptJsonSchema(input.categoryKeys);
  const attempts: OcrAttempt[] = [];

  for (const provider of input.providers) {
    if (input.signal?.aborted) throw new OcrCancelledError();
    const remaining = budget - (clock() - startedAt);
    if (remaining <= 0) {
      attempts.push({ provider: provider.id, model: provider.model, ok: false, code: "TIMEOUT", durationMs: 0 });
      break;
    }
    const attemptStart = clock();
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(input.timeoutMs, remaining)));
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    const fail = (code: OcrFailureCode, details: { httpStatus?: number | null; body?: string | null } = {}) => {
      const durationMs = Math.round(clock() - attemptStart);
      attempts.push({ provider: provider.id, model: provider.model, ok: false, code, durationMs });
      logger.warn(
        { provider: provider.id, model: provider.model, code, httpStatus: details.httpStatus ?? null, durationMs, ...(details.body ? { body: details.body } : {}) },
        "un proveedor de OCR ha fallado",
      );
    };

    let raw: string;
    try {
      const format = input.imageFormat ?? provider.defaultImageFormat;
      raw = await provider.extract({ image: await input.imageFor(format), mimeType: MIME[format], prompt: input.prompt, schema, signal });
    } catch (error) {
      if (input.signal?.aborted) throw new OcrCancelledError();
      if (error instanceof OcrProviderError) fail(timeout.aborted ? "TIMEOUT" : error.code, { httpStatus: error.httpStatus, body: error.bodyExcerpt });
      // Un error que no es del adaptador (un proveedor inyectado que lanza otra cosa): solo el código.
      else fail(timeout.aborted ? "TIMEOUT" : "NETWORK_ERROR");
      continue;
    }
    if (input.signal?.aborted) throw new OcrCancelledError();

    const parsed = parseScanResponse(raw, { categoryKeys: input.categoryKeys, latestDate: input.latestDate });
    if (!parsed.ok) {
      fail(parsed.reason);
      continue;
    }
    attempts.push({ provider: provider.id, model: provider.model, ok: true, code: null, durationMs: Math.round(clock() - attemptStart) });
    return { ok: true, status: parsed.status, provider: provider.id, model: provider.model, result: parsed.result, rawResponse: raw, attempts };
  }
  return { ok: false, failureCode: failureOf(attempts), attempts };
}
