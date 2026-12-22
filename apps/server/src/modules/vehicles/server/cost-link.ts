import type { CostOptions } from "@fogarr/module-vehicles/domain/types";
import type { Cost } from "@fogarr/core/contract";
import { getCostFor, recordCost, removeCost, updateCost } from "@/core/costs";
import type { TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { refOf } from "./common";

// Única pieza que habla con `@/core/costs` (apartado 8.1). El vehículo es siempre a quien se imputa.
// Los errores `COST_LOCKED_*` no se capturan: deshacen también el registro.

export type CostableEntity = "refuel" | "serviceRecord" | "inspection" | "insurancePolicy" | "taxPayment" | "fine" | "otherCost";

export interface CostState {
  entity: CostableEntity;
  id: string;
  vehicleId: string;
  /** Importe que tenía el registro; `null` en un alta. */
  before: { amountCents: number | null; date: string; description: string } | null;
  /** Importe con el que queda. `null` borra el coste (y su gasto). */
  amountCents: number | null;
  date: string;
  description: string;
  options: CostOptions | undefined;
  /** «Añadir a Gastos» si no se dice nada (ajustes del módulo). Solo cuenta al nacer el coste. */
  createExpenseByDefault: boolean;
}

/**
 * Deja el coste de un registro como el registro, en su transacción y con sus adjuntos ya enlazados.
 * Devuelve el coste solo si se ha escrito: es el que trae el aviso de que su gasto no se pudo crear.
 */
export async function syncCost(ctx: HouseholdContext, tx: TenantDb, state: CostState, t: Translate): Promise<Cost | null> {
  const inTx = { ...ctx, db: tx };
  const source = refOf(state.entity, state.id);
  const { before, amountCents, date, description, options } = state;
  if (amountCents === null) {
    if (before !== null && before.amountCents !== null) await removeCost(inTx, source);
    return null;
  }
  const paidByMemberId = options?.paidByMemberId;
  if (before === null || before.amountCents === null) {
    return recordCost(inTx, { source, subject: refOf("vehicle", state.vehicleId), amountCents, date, description, paidByMemberId, categoryHint: "vehicle", createExpense: options?.createExpense ?? state.createExpenseByDefault }, t);
  }
  const patch = {
    ...(amountCents === before.amountCents ? {} : { amountCents }),
    ...(date === before.date ? {} : { date }),
    ...(description === before.description ? {} : { description }),
    ...(paidByMemberId === undefined ? {} : { paidByMemberId }),
  };
  // Sin nada que cambiar no se toca un gasto que quizá ya esté liquidado.
  if (Object.keys(patch).length === 0 && options?.createExpense !== true) return null;
  return updateCost(inTx, source, { ...patch, createExpense: options?.createExpense ?? false }, t);
}

/** Al borrar el registro: su coste y, salvo que se pida conservarlo, su gasto. */
export const dropCost = (ctx: HouseholdContext, tx: TenantDb, entity: CostableEntity, id: string, deleteExpense: boolean | undefined) =>
  removeCost({ ...ctx, db: tx }, refOf(entity, id), deleteExpense === undefined ? {} : { deleteExpense });

/** El coste para la respuesta: el actual, con el aviso de la escritura que acaba de hacerse. */
export async function costForDetail(ctx: HouseholdContext, entity: CostableEntity, id: string, t: Translate, written: Cost | null = null): Promise<Cost | null> {
  const cost = await getCostFor(ctx, refOf(entity, id), t);
  return cost && written?.warning ? { ...cost, warning: written.warning } : cost;
}
