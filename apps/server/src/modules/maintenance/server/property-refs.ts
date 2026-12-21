import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { ensureDefaultProperty } from "./default-property";
import { assetRetired, invalid, notFound, propertyArchived } from "./errors";

// Comprobaciones de vivienda, elemento y estancia que usan inventario, tareas e intervenciones.
// 404 si no existen en el hogar; 409 PROPERTY_ARCHIVED o ASSET_RETIRED si no admiten nada nuevo.
// Bloquean la fila con `FOR KEY SHARE` dentro de la transacción de quien llama: archivar una
// vivienda o retirar o borrar un elemento (`FOR UPDATE`) espera a que confirme, y viceversa.
// Orden de bloqueo: elemento → vivienda → recordatorios.

/** La vivienda indicada o, sin ella, la vivienda por defecto (que se crea si no hay ninguna). Sin archivar. */
export async function usableProperty(ctx: HouseholdContext, tx: TenantDb, propertyId?: string): Promise<{ id: string; name: string }> {
  const query = tx.selectFrom("maintenance_property").select(["id", "name", "archivedAt"]).forKeyShare();
  if (propertyId === undefined) {
    const current = await query.where("isDefault", "=", true).where("archivedAt", "is", null).executeTakeFirst();
    return current ? { id: current.id, name: current.name } : ensureDefaultProperty(ctx, tx);
  }
  const row = await query.where("id", "=", propertyId).executeTakeFirst();
  if (!row) throw notFound("Vivienda");
  if (row.archivedAt !== null) throw propertyArchived();
  return { id: row.id, name: row.name };
}

/**
 * El elemento, sin retirar y en una vivienda sin archivar. Con `allowRetired` (anotar un trabajo
 * que ya se hizo) no importa ninguna de las dos cosas.
 */
export async function usableAsset(
  ctx: HouseholdContext,
  tx: TenantDb,
  assetId: string,
  options: { allowRetired?: boolean } = {},
): Promise<{ id: string; name: string; propertyId: string; roomId: string | null }> {
  const row = await tx.selectFrom("maintenance_asset").select(["id", "name", "propertyId", "roomId", "status"]).where("id", "=", assetId).forKeyShare().executeTakeFirst();
  if (!row) throw notFound("Elemento");
  if (options.allowRetired !== true) {
    if (row.status === "RETIRED") throw assetRetired();
    await usableProperty(ctx, tx, row.propertyId);
  }
  return { id: row.id, name: row.name, propertyId: row.propertyId, roomId: row.roomId };
}

/** La estancia es de esa vivienda; si no, 422 en `roomId`. */
export async function assertRoom(tx: TenantDb, roomId: string, propertyId: string): Promise<void> {
  const row = await tx.selectFrom("maintenance_room").select("id").where("id", "=", roomId).where("propertyId", "=", propertyId).forKeyShare().executeTakeFirst();
  if (!row) throw invalid("roomId", "La estancia no es de esa vivienda");
}
