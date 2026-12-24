import { lockCostSource } from "@/core/costs";
import type { TenantDb } from "@/core/db";
import { closedHousehold } from "./errors";
import { findExpenseOrigin, lockExpense } from "./expenses.repo";

// Bloqueos que serializan escrituras de Gastos que, sin ellos, podrían cruzarse y dejar datos
// incoherentes (informe de Gastos, §3.4 y §3.7). Todos duran hasta el final de la transacción.

/**
 * Clave de bloqueo de los presupuestos de una categoría (en el hogar: `lockKey` la combina
 * con él). La toman TODAS las escrituras de reglas de esa categoría (`setBudget`,
 * `removeBudget`) y el borrado de categorías (`removeCategory`), antes de leer las reglas.
 */
export const budgetLockKey = (categoryId: string) => `expenses.budget:${categoryId}`;

/**
 * Clave de lo que deben los miembros con tutores (RF-GAS-19 CA4). La toma quien vaya a leer su saldo para
 * escribir un traspaso, DESPUÉS de sus propias escrituras: dos cambios a la vez no asumen la misma deuda
 * ni la dejan sin asumir. Con ella tomada no se crean cuentas del libro (`setGuardians` crea antes las de un miembro y
 * sus tutores) ni se toca un coste (`syncFromProvider` va antes): quien los tenga puede estar esperándola. Va detrás del gasto (o el pago) y del hogar, y antes de las series de recordatorios.
 */
export const GUARDIAN_DEBT_LOCK = "expenses.guardianDebt";

/**
 * Congela la pertenencia al hogar mientras se escribe un gasto (alta o edición): bloquea con
 * `FOR SHARE` las filas de los miembros ACTIVOS. Una baja (`core.members.remove`) o un cambio
 * de un miembro bloqueado espera a que el gasto se confirme, y un gasto que llega después de
 * una baja ya confirmada lee al miembro como inactivo (422). Sin esto, la clave ajena del
 * pagador y de las partes no basta: solo impide BORRAR la fila del miembro, no cambiar su
 * estado, y el gasto podía quedar a nombre de alguien que salió a la vez.
 *
 * Se bloquean TODOS los activos, no solo pagador y participantes: quiénes participan no se
 * sabe hasta haber leído a los miembros (el reparto predeterminado depende de los activos y
 * de sus perfiles), y leerlos antes de bloquear dejaría una ventana. Los miembros se leen
 * DESPUÉS de llamar aquí (`loadMembers`), con lo último confirmado.
 *
 * Orden: primero el hogar (`FOR KEY SHARE`) y después los miembros, el mismo que siguen las
 * escrituras del núcleo (`tx.lock()` del hogar y luego `core_member`). Sin él, una baja que
 * ya tiene el hogar y espera a un miembro bloqueado aquí, y este gasto, que espera al hogar
 * por la clave ajena `householdId` al insertar, se interbloquearían.
 *
 * Si el hogar se ha cerrado para borrarse mientras se esperaba, 404 y no se escribe nada (RF-NUC-28).
 */
export async function lockActiveMembers(tx: TenantDb): Promise<void> {
  const household = await tx.selectFrom("core_household").select("removalDueAt").forKeyShare().executeTakeFirst();
  if (!household || household.removalDueAt !== null) throw closedHousehold();
  await tx.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").forShare().execute();
}

/**
 * Bloquea un gasto para cambiarlo o borrarlo y, antes, la clave de su ORIGEN: la entidad de otro
 * módulo de la que procede (RF-GAS-57) o, si no procede de ninguna, el propio gasto, que es el origen
 * de su coste si se ha imputado a una entidad (RF-NUC-174). Orden único con el servicio de costes del núcleo:
 *
 *   clave del origen → gasto → hogar y miembros → coste
 *
 * Los dos sentidos se cruzan: `updateCost` toma la clave del origen y llama al proveedor, que
 * bloquea el gasto; y una edición en Gastos bloquea el gasto y acaba escribiendo el coste
 * (`syncFromProvider`). Si la edición tomase primero el gasto, cada una esperaría a la otra.
 *
 * El origen se lee sin bloquear: es inmutable salvo que el proveedor lo vacíe, y eso ocurre con
 * esta misma clave tomada. Quien llama relee la fila DESPUÉS: si el origen ya está vacío, la
 * clave sobra, pero no estorba, y no hay nada que sincronizar. Es reentrante: cuando el que
 * llama es el núcleo, la transacción ya tiene la clave.
 */
export async function lockExpenseAndOrigin(tx: TenantDb, expenseId: string): ReturnType<typeof lockExpense> {
  const origin = await findExpenseOrigin(tx, expenseId);
  await lockCostSource(tx, origin ?? { moduleId: "expenses", entityType: "expense", entityId: expenseId });
  return lockExpense(tx, expenseId);
}
