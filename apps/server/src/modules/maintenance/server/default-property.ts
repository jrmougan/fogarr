import { createId } from "@fogarr/core/lib/ids";
import { truncate } from "@fogarr/core/lib/text";
import type { TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";

/** Serializa en el hogar todo lo que decide cuál es la vivienda por defecto. Se pide ANTES que ninguna fila. */
export const lockProperties = (tx: TenantDb): Promise<void> => tx.lockKey("maintenance.property");

export const propertyRef = (propertyId: string) => ({ moduleId: "maintenance", entityType: "property", entityId: propertyId }) as const;

/**
 * La vivienda por defecto del hogar; si no hay ninguna activa, la crea con el nombre del hogar
 * (RF-MAN-01). Un hogar que ya tuviera viviendas sin ninguna por defecto se queda con la primera.
 * El bloqueo hace que dos a la vez den una sola.
 */
export async function ensureDefaultProperty(ctx: HouseholdContext, tx: TenantDb): Promise<{ id: string; name: string }> {
  await lockProperties(tx);
  const first = await tx
    .selectFrom("maintenance_property")
    .select(["id", "name", "isDefault"])
    .where("archivedAt", "is", null)
    .orderBy("isDefault", "desc")
    .orderBy("sortOrder")
    .orderBy("id")
    .limit(1)
    .forKeyShare()
    .executeTakeFirst();
  if (first) {
    if (!first.isDefault) await tx.updateTable("maintenance_property").set({ isDefault: true, updatedAt: ctx.now }).where("id", "=", first.id).execute();
    return { id: first.id, name: first.name };
  }
  const id = createId();
  const name = truncate(ctx.household.name, 80);
  await tx
    .insertInto("maintenance_property")
    .values({ id, name, isDefault: true, createdByMemberId: ctx.member.id, createdAt: ctx.now, updatedAt: ctx.now })
    .execute();
  // Sin entrada en la actividad: no la ha añadido nadie, viene con el módulo.
  await emit(ctx, "maintenance.property.created", { propertyId: id }, { tx, ref: propertyRef(id), audit: false });
  return { id, name };
}

/** `lifecycle.onEnable`: al activar el módulo o crear el hogar con él activo. Reactivarlo no crea otra. */
export async function createDefaultProperty(ctx: HouseholdContext): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    await ensureDefaultProperty(ctx, tx);
  });
}
