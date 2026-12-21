import { createHash } from "node:crypto";
import { ConflictError } from "@fogarr/core/kernel";
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { createId, isClientId } from "@fogarr/core/lib/ids";
import type { HouseholdContext } from "@/core/kernel";
import { todayOf } from "./common";
import { invalid } from "./errors";

// Lo común a las altas que se apuntan sobre la marcha (repostajes y lecturas).

/** Objetos con las claves ordenadas y sin `undefined`; las listas conservan su orden. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => [key, canonical(item)]));
}

export interface ClientCreation {
  id: string;
  /** sha256 de la entrada tal como llegó, con su vehículo; `null` si el identificador lo pone el servidor. */
  hash: string | null;
}

/**
 * Identificador y huella de un alta. Con `id` de cliente, un reenvío se compara con la huella guardada
 * y no con el registro: tras editarlo, el alta original sigue siendo la misma.
 */
export function clientCreation(input: { id?: string | undefined; householdId?: string }, optionId: string | undefined): ClientCreation {
  const { id: sent, householdId: _householdId, ...content } = input;
  const id = sent ?? optionId;
  if (id === undefined) return { id: createId(), hash: null };
  if (!isClientId(id)) throw invalid("id", "El identificador de cliente no es un cuid2");
  return { id, hash: createHash("sha256").update(JSON.stringify(canonical(content))).digest("hex") };
}

export const idReused = () => new ConflictError("Ese identificador ya está en uso con otro contenido", { reason: "log-id-reused" });

/** Día de algo ya hecho: nunca futuro. «Mañana» solo puede venir de un dispositivo en otra zona, y es hoy. */
export function pastDay(ctx: HouseholdContext, date: PlainDate | undefined, field: string): PlainDate {
  const today = todayOf(ctx);
  if (date === undefined || date <= today) return date ?? today;
  if (date > addToPlainDate(today, { days: 1 })) throw invalid(field, "No se puede apuntar en una fecha futura");
  return today;
}
