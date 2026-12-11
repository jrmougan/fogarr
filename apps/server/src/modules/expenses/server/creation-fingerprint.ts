import { createHash } from "node:crypto";
import type { ExpenseCreateInput } from "@fogarr/module-expenses/domain/types";

/**
 * Huella de un alta de gasto con `id` de cliente (RF-GAS-01 CA6): sha256 de la entrada tal
 * como llegó, sin el `id` (es la clave) ni el hogar (sale de la ruta), con las claves de los
 * objetos ordenadas y sin los campos ausentes. Se guarda con el gasto
 * (`expenses_expense.clientInputHash`) y un reenvío con el mismo `id` se compara con ELLA, no
 * con el estado actual del gasto: tras editarlo, el reenvío del alta original sigue siendo
 * «la misma alta». Lo que el cliente dejó al valor por defecto no entra (no viaja), así que
 * un cambio de los valores por defecto entre el envío y el reenvío no lo convierte en otra.
 */
export function creationFingerprint(input: ExpenseCreateInput & { householdId?: string }): string {
  const { id: _id, householdId: _householdId, ...content } = input;
  return createHash("sha256").update(JSON.stringify(canonical(content))).digest("hex");
}

/** Objetos con las claves ordenadas y sin `undefined`; las listas conservan su orden. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}
