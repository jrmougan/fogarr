import { PolicyError } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";

/**
 * Rastro de «pasar a compartido» (`expenses_shared_expense`, RF-GAS-08 CA4): 409 `EXPENSE_ALREADY_SHARED`, con
 * dónde está, si el gasto con ese id salió de este hogar; `null` si no. El rastro dura lo que el hogar.
 */
export async function alreadyShared(db: TenantDb, expenseId: string): Promise<PolicyError | null> {
  const moved = await db.selectFrom("expenses_shared_expense").select(["targetHouseholdId", "targetExpenseId"]).where("expenseId", "=", expenseId).executeTakeFirst();
  return moved ? new PolicyError("EXPENSE_ALREADY_SHARED", "El gasto ya está en un hogar compartido", { targetHouseholdId: moved.targetHouseholdId, expenseId: moved.targetExpenseId }) : null;
}
