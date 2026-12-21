import { MAINTENANCE_DEFAULT_SETTINGS, maintenanceSettingsSchema, type MaintenanceSettings } from "@fogarr/module-maintenance/domain/types";
import type { TenantDb } from "@/core/db";
import { getModuleSettings, setModuleSettings } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";

/** Completa lo guardado con los valores por defecto; un valor que no cumpla el esquema se ignora. */
export function parseSettings(stored: Record<string, unknown>): MaintenanceSettings {
  const settings = { ...MAINTENANCE_DEFAULT_SETTINGS };
  for (const key of Object.keys(maintenanceSettingsSchema.shape) as Array<keyof MaintenanceSettings>) {
    const parsed = maintenanceSettingsSchema.shape[key].safeParse(stored[key]);
    if (parsed.success) Object.assign(settings, { [key]: parsed.data });
  }
  return settings;
}

/** Ajustes del módulo en el hogar (apartado 4.7). */
export async function readSettings(ctx: Pick<HouseholdContext, "db">, db: TenantDb = ctx.db): Promise<MaintenanceSettings> {
  return parseSettings(await getModuleSettings(ctx as HouseholdContext, "maintenance", db));
}

export const getSettings = (ctx: HouseholdContext): Promise<MaintenanceSettings> => readSettings(ctx);

/** Cambia los ajustes enviados. Los avisos ya programados siguen con los suyos hasta la próxima sincronización. */
export async function setSettings(ctx: HouseholdContext, input: { [K in keyof MaintenanceSettings]?: MaintenanceSettings[K] | undefined }): Promise<MaintenanceSettings> {
  requirePermission(ctx, "maintenance.property.update");
  return ctx.db.transaction(async (tx) => {
    // Se guarda el objeto entero: dos cambios a la vez, uno detrás de otro.
    await tx.lockKey("maintenance.settings");
    const current = await readSettings(ctx, tx);
    const next = Object.fromEntries(
      (Object.keys(current) as Array<keyof MaintenanceSettings>).map((key) => [key, input[key] ?? current[key]]),
    ) as MaintenanceSettings;
    await setModuleSettings(ctx, "maintenance", next, tx);
    return next;
  });
}
