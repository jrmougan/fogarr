import { resolveSettings, type VehiclesSettings } from "@fogarr/module-vehicles/domain/settings";
import type { TenantDb } from "@/core/db";
import { getModuleSettings } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";

/** Ajustes del módulo en el hogar (apartado 4.3). Vale con la `db` de un trabajo o de un evento. */
export async function readSettings(db: TenantDb): Promise<VehiclesSettings> {
  const { timezone } = await db.selectFrom("core_household").select("timezone").executeTakeFirstOrThrow();
  return resolveSettings(await getModuleSettings({ db } as HouseholdContext, "vehicles", db), timezone);
}
