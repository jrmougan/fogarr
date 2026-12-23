import { isClientId } from "@fogarr/core/lib/ids";
import type { CostInput } from "@fogarr/module-pets/domain/types";
import type { Cost } from "@fogarr/core/contract";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { alreadySaved, invalid, isUniqueViolation } from "./errors";

interface Creation<T> {
  /** `id` que el formulario generó al abrirse; sin él, cada envío es un alta nueva. */
  id: string | undefined;
  /** Clave primaria de la tabla: con ella chocan dos envíos simultáneos. */
  pkey: string;
  /** Lo guardado con ese `id`, si es la misma alta; `null` si no hay nada; si es otra cosa, lanza `alreadySaved()`. */
  find(db: TenantDb, id: string): Promise<T | null>;
  create(tx: TenantDb): Promise<T>;
}

/** Un alta que se puede repetir tras un corte (RF-MAS-111 y 112): la segunda vez devuelve lo ya guardado, sin otro gasto. */
export async function createOnce<T>(ctx: HouseholdContext, { id, pkey, find, create }: Creation<T>): Promise<T> {
  if (id !== undefined && !isClientId(id)) throw invalid("id", "El identificador de cliente no es un cuid2");
  try {
    return await ctx.db.transaction(async (tx) => (id === undefined ? null : await find(tx, id)) ?? (await create(tx)));
  } catch (error) {
    if (id === undefined || !isUniqueViolation(error, pkey)) throw error;
    const saved = await find(ctx.db, id);
    if (saved === null) throw alreadySaved();
    return saved;
  }
}

interface Paid {
  cost?: CostInput | null | undefined;
  receiptAttachmentIds?: readonly string[] | undefined;
}

/** ¿Lleva lo guardado el mismo coste y los mismos tickets? Sin permiso para verlos no se han podido enviar. */
export function isSamePayment(ctx: HouseholdContext, saved: { cost: Cost | null; receiptAttachmentIds: readonly string[] }, { cost, receiptAttachmentIds = [] }: Paid): boolean {
  if (!ctx.can("pets.cost.read")) return true;
  const tickets = new Set(receiptAttachmentIds);
  if (tickets.size !== saved.receiptAttachmentIds.length || !saved.receiptAttachmentIds.every((id) => tickets.has(id))) return false;
  if (!cost || !saved.cost) return !cost && !saved.cost;
  return (
    cost.amountCents === saved.cost.amountCents &&
    (cost.date === undefined || cost.date === saved.cost.date) &&
    (cost.paidByMemberId === undefined || cost.paidByMemberId === saved.cost.paidByMemberId) &&
    (cost.createExpense === undefined || cost.createExpense === (saved.cost.status === "LINKED"))
  );
}
