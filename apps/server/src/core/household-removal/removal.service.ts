import type { Transaction } from "kysely";
import type { HouseholdRemoveInput } from "@fogarr/core/contract";
import type { DB } from "@/core/db";
import type { IdentityCall } from "@/core/identity";
import type { HouseholdContext } from "@/core/kernel";

/**
 * Borra un hogar y TODO lo suyo, y deja anotados sus ficheros en `core_household_removal`, en la
 * transacción de quien llama, que ya tiene el hogar bloqueado (`FOR UPDATE`) y ha comprobado que
 * puede. No mira permisos ni el tipo: también borra el hogar personal al borrar la cuenta.
 */
export async function deleteHousehold(_trx: Transaction<DB>, _householdId: string, _options: { now: Date }): Promise<void> {
  throw new Error("pendiente");
}
/** Pide a la cola que borre ya los ficheros. DESPUÉS de confirmar; si no se puede, lo hará el cron. Nunca lanza. */
export async function requestFilePurge(): Promise<void> {
  throw new Error("pendiente");
}
/** `households.remove` (RF-NUC-28). */
export async function removeHousehold(_ctx: HouseholdContext, _input: HouseholdRemoveInput, _call: IdentityCall): Promise<{ id: string; removed: true }> {
  throw new Error("pendiente");
}
