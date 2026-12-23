import { NotFoundError, type ModuleId } from "@fogarr/core/kernel";
import { jsonb, type TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";

// Ajustes de un módulo en un hogar (`core_household_module.settings`;
// 02-arquitectura-modular.md, apartado 6.1). El núcleo solo guarda y devuelve el objeto: su
// forma, sus valores por defecto y el permiso para cambiarlo son del módulo, que valida con
// el esquema de su descriptor. Un módulo solo pide los SUYOS.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Ajustes guardados del módulo en este hogar, tal cual (`{}` si no se ha guardado nada o el
 * módulo no tiene fila). Quien llama los completa con sus valores por defecto.
 */
export async function getModuleSettings(ctx: Pick<HouseholdContext, "db">, moduleId: ModuleId, db: TenantDb = ctx.db): Promise<Record<string, unknown>> {
  const row = await db.selectFrom("core_household_module").select("settings").where("moduleId", "=", moduleId).executeTakeFirst();
  return isRecord(row?.settings) ? row.settings : {};
}

/**
 * Sustituye los ajustes del módulo en este hogar. NO comprueba permisos ni valida la forma:
 * lo llama el servicio del propio módulo, después de su `requirePermission` y de validar con
 * su esquema. Un módulo sin fila en el hogar (nunca activado) no tiene ajustes: 404.
 */
export async function setModuleSettings(ctx: HouseholdContext, moduleId: ModuleId, settings: Record<string, unknown>, db: TenantDb = ctx.db): Promise<void> {
  const result = await db.updateTable("core_household_module").set({ settings: jsonb(settings) }).where("moduleId", "=", moduleId).executeTakeFirst();
  if (result.numUpdatedRows === 0n) throw new NotFoundError("Módulo no encontrado");
}
