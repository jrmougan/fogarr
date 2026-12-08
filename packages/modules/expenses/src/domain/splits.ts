import { allocate } from "@fogarr/core/lib/money";
import type { ExpenseSplit } from "./types";

/**
 * Reparto `EQUAL` (docs/spec/02-gastos.md, anexo A.2): `allocate(total, [1…1])` sobre los
 * participantes en ORDEN CANÓNICO (por `joinedAt` y `memberId` ascendentes). Quien llama
 * entrega los miembros ya ordenados; el céntimo sobrante va a los primeros.
 *
 * TODO(expenses): portar de killbill el resto de estrategias (`SHARES`, `PERCENT`,
 * `CUSTOM`, `EXCLUSIVE`, `ITEMIZED`), el ledger y sus tests.
 */
export function splitEqually(amountCents: number, memberIds: readonly string[]): ExpenseSplit[] {
  if (amountCents <= 0) throw new RangeError("splitEqually: el importe debe ser mayor que 0");
  if (memberIds.length === 0) throw new RangeError("splitEqually: hace falta al menos un participante");
  if (new Set(memberIds).size !== memberIds.length) {
    throw new RangeError("splitEqually: hay participantes repetidos");
  }
  const parts = allocate(amountCents, memberIds.map(() => 1));
  return memberIds.map((memberId, index) => ({ memberId, amountCents: parts[index] ?? 0 }));
}
