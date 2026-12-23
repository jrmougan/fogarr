import type { HouseholdContext } from "@/core/kernel";
import { proposeClosingPayments } from "./closing.service";
import { releaseMissedGuardians } from "./guardians.service";
import { releaseMissedDeletions } from "./receipt-attachments.service";
import { resumeScanRequests } from "./receipt-scan-requests.service";

/**
 * `lifecycle.onEnable`: pone al día los tickets con lo que pasó mientras el módulo estaba
 * desactivado, en la transacción que lo activa. Idempotente; en un hogar nuevo no hay nada. Primero
 * las fotos borradas: las lecturas que esperaban por ellas ya no se reanudan. Quita los tutores que ya no pueden serlo (RF-GAS-19 CA5). Si el hogar empezó a saldar
 * cuentas con el módulo desactivado, propone ahora los pagos (RF-GAS-42).
 */
export async function prepareExpenses(ctx: HouseholdContext): Promise<void> {
  await releaseMissedDeletions(ctx);
  await resumeScanRequests(ctx);
  await releaseMissedGuardians(ctx);
  if (ctx.household.status === "SETTLING") await proposeClosingPayments(ctx);
}
