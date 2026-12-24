import { forEachHousehold } from "@/core/jobs";
import type { JobHandler } from "@/core/kernel";
import { purgeRawResponses } from "./receipt-scans.service";

/**
 * Trabajo diario `expenses.receiptScans.purge` (RF-GAS-30 CA1b): anula las respuestas originales de más de 30
 * días, también en un hogar que ya no lee tickets, archivado o saldando cuentas. Repetirlo no cambia nada.
 */
export const purgeReceiptScans: JobHandler = async (_payload, run) => {
  await forEachHousehold("expenses", { now: run.now, signal: run.signal, statuses: ["ACTIVE", "SETTLING", "ARCHIVED"] }, ({ db, now }) => purgeRawResponses(db, now));
};
