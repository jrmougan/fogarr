import { resolveSettings, type PetsSettings } from "@fogarr/module-pets/domain/settings";
import type { TenantDb } from "@/core/db";
import { getModuleSettings } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";

/** Ajustes del módulo en el hogar (apartado 4.17). Vale con la `db` de un trabajo o de un evento. */
export const readSettings = async (db: TenantDb): Promise<PetsSettings> => resolveSettings(await getModuleSettings({ db } as HouseholdContext, "pets", db));
