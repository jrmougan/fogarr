import type { CostInput } from "@fogarr/module-pets/domain/types";
import type { Cost } from "@fogarr/core/contract";
import type { EntityRef } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { getCostFor, recordCost, removeCost, updateCost } from "@/core/costs";
import type { TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { refOf, type PetsEntity } from "./common";
import { readSettings } from "./read-settings";

// Única pieza que habla con `@/core/costs` (RF-MAS-110). El módulo no guarda importes: el coste vive en el
// núcleo. Los errores `COST_LOCKED_*` no se capturan: deshacen también el registro.

export interface CostChange {
  changed: boolean;
  cost: Cost | null;
}
/** Lo que lleva coste. */
export type CostableEntity = Extract<PetsEntity, "vetVisit" | "supplyPurchase" | "serviceRecord">;
/** De qué es el coste: su registro, a quién se le apunta y qué dice su gasto. */
export interface CostOf {
  type: CostableEntity;
  id: string;
  subject: EntityRef;
  /** Genérica: en Gastos la ve quien no tiene acceso a la salud de la mascota. */
  description: string;
}
const UNCHANGED: CostChange = { changed: false, cost: null };

/**
 * Deja el coste de un registro como se pide, en su transacción y con sus facturas ya enlazadas. Sin `input`
 * solo sigue a la fecha del registro, si llevaba la suya; `null` lo quita. `cost`, el recién escrito, es el
 * que trae el aviso de que su gasto no se pudo crear.
 */
export async function syncCost(
  ctx: HouseholdContext,
  tx: TenantDb,
  { of, dateBefore, date, input }: { of: CostOf; dateBefore: PlainDate | null; date: PlainDate; input: CostInput | null | undefined },
  t: Translate,
): Promise<CostChange> {
  if (input === undefined && (dateBefore === null || dateBefore === date)) return UNCHANGED;
  const inside = { ...ctx, db: tx };
  const source = refOf(of.type, of.id);
  const current = await getCostFor(inside, source, t);
  if (input === null) {
    if (current) await removeCost(inside, source);
    return { changed: current !== null, cost: null };
  }
  if (!current) {
    if (input === undefined) return UNCHANGED;
    const createExpense = input.createExpense ?? (await readSettings(tx)).createExpenseByDefault;
    const cost = await recordCost(
      inside,
      { source, subject: of.subject, amountCents: input.amountCents, date: input.date ?? date, description: of.description, paidByMemberId: input.paidByMemberId, categoryHint: "pets", createExpense },
      t,
    );
    return { changed: true, cost };
  }
  const wantedDate = input?.date ?? (current.date === dateBefore ? date : current.date);
  const patch = {
    ...(input === undefined || input.amountCents === current.amountCents ? {} : { amountCents: input.amountCents }),
    ...(wantedDate === current.date ? {} : { date: wantedDate }),
    ...(input?.paidByMemberId === undefined || input.paidByMemberId === current.paidByMemberId ? {} : { paidByMemberId: input.paidByMemberId }),
  };
  // Sin nada que cambiar no se toca un gasto que quizá ya esté liquidado.
  if (Object.keys(patch).length === 0 && (input?.createExpense !== true || current.status === "LINKED")) return UNCHANGED;
  return { changed: true, cost: await updateCost(inside, source, { ...patch, createExpense: input?.createExpense ?? false }, t) };
}

/** Al borrar un registro: su coste y, salvo que se pida conservarlo, su gasto (RF-MAS-115). */
export const dropCost = (ctx: HouseholdContext, tx: TenantDb, type: CostableEntity, id: string, deleteExpense: boolean | undefined) =>
  removeCost({ ...ctx, db: tx }, refOf(type, id), deleteExpense === undefined ? {} : { deleteExpense });

/** El coste para la respuesta, con el aviso de la escritura que acaba de hacerse. `null` sin `pets.cost.read`. */
export async function costForDetail(ctx: HouseholdContext, type: CostableEntity, id: string, t: Translate, written: Cost | null = null): Promise<Cost | null> {
  if (!ctx.can("pets.cost.read")) return null;
  const cost = await getCostFor(ctx, refOf(type, id), t);
  return cost && written?.warning ? { ...cost, warning: written.warning } : cost;
}
