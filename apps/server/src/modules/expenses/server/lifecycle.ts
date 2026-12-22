import type { HouseholdContext } from "@/core/kernel";
import { releaseMissedDeletions } from "./receipt-attachments.service";

/**
 * `lifecycle.onEnable`: pone al día los tickets con lo que pasó mientras el módulo estaba
 * desactivado, en la transacción que lo activa. Idempotente; en un hogar nuevo no hay nada.
 */
export async function prepareExpenses(ctx: HouseholdContext): Promise<void> {
  await releaseMissedDeletions(ctx);
}
