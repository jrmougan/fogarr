import { mergeSettings, type PetsSettings, type UpdateSettingsInput } from "@fogarr/module-pets/domain/settings";
import { setModuleSettings } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { readSettings } from "./read-settings";

export async function getSettings(ctx: HouseholdContext): Promise<PetsSettings> {
  requirePermission(ctx, "pets.pet.read");
  return readSettings(ctx.db);
}

/** Cambia los ajustes enviados. No modifica las pautas ya creadas (RF-MAS-34 d). */
export async function updateSettings(ctx: HouseholdContext, input: UpdateSettingsInput): Promise<PetsSettings> {
  requirePermission(ctx, "pets.settings.manage");
  return ctx.db.transaction(async (tx) => {
    // Se guarda el objeto entero: dos cambios a la vez, uno detrás de otro.
    await tx.lockKey("pets.settings");
    const merged = mergeSettings(await readSettings(tx), input);
    await setModuleSettings(ctx, "pets", merged, tx);
    return merged;
  });
}
