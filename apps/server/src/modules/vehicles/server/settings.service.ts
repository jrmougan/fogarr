import { mergeSettings, type UpdateSettingsInput, type VehiclesSettings } from "@fogarr/module-vehicles/domain/settings";
import { setModuleSettings } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { sourceOf } from "./common";
import { readSettings } from "./read-settings";
import { refreshHousehold } from "./refresh";

export async function getSettings(ctx: HouseholdContext): Promise<VehiclesSettings> {
  requirePermission(ctx, "vehicles.vehicle.read");
  return readSettings(ctx.db);
}

/** Cambia los ajustes enviados y pone al día los recordatorios con los nuevos umbrales y antelaciones. */
export async function updateSettings(ctx: HouseholdContext, input: UpdateSettingsInput): Promise<VehiclesSettings> {
  requirePermission(ctx, "vehicles.settings.manage");
  const next = await ctx.db.transaction(async (tx) => {
    // Se guarda el objeto entero: dos cambios a la vez, uno detrás de otro.
    await tx.lockKey("vehicles.settings");
    const merged = mergeSettings(await readSettings(tx), input);
    await setModuleSettings(ctx, "vehicles", merged, tx);
    return merged;
  });
  await refreshHousehold(sourceOf(ctx, ctx.db));
  return next;
}
