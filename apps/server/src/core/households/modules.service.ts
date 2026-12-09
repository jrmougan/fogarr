import type { HouseholdModule, ModuleSetInput } from "@fogarr/core/contract";
import { isModuleAllowed, NotFoundError, PolicyError, type ModuleId } from "@fogarr/core/kernel";
import type { HouseholdContext, ModuleLifecycle } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import type { LoadedHouseholdContext } from "./context";
import { listHouseholdModules, type ModuleListingOptions } from "./households.service";

export interface SetModuleOptions extends ModuleListingOptions {
  /** `lifecycle` del manifiesto de servidor del módulo, si lo declara. */
  lifecycle?: ((moduleId: ModuleId) => ModuleLifecycle | undefined) | undefined;
  /** Vuelve a leer el contexto del hogar tras el cambio (módulos activos y permisos al día). */
  reload(): Promise<LoadedHouseholdContext>;
}

/**
 * Activa o desactiva un módulo en el hogar (RF-NUC-56 a RF-NUC-58). Desactivar nunca borra
 * datos: solo cambia la fila de `core_household_module`, y con ella la guarda de módulo de
 * la API (404), la navegación y los permisos. Un módulo desconocido o retirado en la
 * instancia (`FOGARR_DISABLED_MODULES`) no existe: 404.
 */
export async function setModuleEnabled(
  ctx: HouseholdContext,
  input: ModuleSetInput & { moduleId: string },
  options: SetModuleOptions,
): Promise<HouseholdModule> {
  requirePermission(ctx, "core.household.manageModules");
  const descriptor = options.descriptors.find((candidate) => candidate.id === input.moduleId);
  if (!descriptor || options.disabledModules.includes(descriptor.id)) throw new NotFoundError("Módulo no encontrado");
  if (input.enabled && !isModuleAllowed(descriptor, ctx.household.type)) {
    throw new PolicyError("MODULE_NOT_ALLOWED", "El tipo de hogar no admite este módulo");
  }

  const stamp = input.enabled ? { enabledAt: ctx.now } : { disabledAt: ctx.now };
  const changed = await ctx.db.transaction(async (trx) => {
    const existing = await trx.selectFrom("core_household_module").select("enabled").where("moduleId", "=", descriptor.id).executeTakeFirst();
    if (!existing) {
      // Sin fila es «inactivo»: desactivarlo no tiene nada que escribir.
      if (!input.enabled) return false;
      await trx.insertInto("core_household_module").values({ moduleId: descriptor.id, enabled: true, ...stamp }).execute();
      return true;
    }
    if (existing.enabled === input.enabled) return false;
    await trx.updateTable("core_household_module").set({ enabled: input.enabled, ...stamp }).where("moduleId", "=", descriptor.id).execute();
    return true;
  });

  const fresh = await options.reload();
  if (changed) {
    const lifecycle = options.lifecycle?.(descriptor.id);
    const hook = await (input.enabled ? lifecycle?.onEnable : lifecycle?.onDisable)?.();
    await hook?.(fresh.ctx);
    // TODO(core/events): emitir `core.module.enabled` / `core.module.disabled` cuando exista el
    // bus de eventos (RF-NUC-57); con él, reanudar o pausar los recordatorios del módulo.
  }
  const module = listHouseholdModules(fresh.ctx, fresh.source, options).items.find((item) => item.id === descriptor.id);
  if (!module) throw new NotFoundError("Módulo no encontrado");
  return module;
}
