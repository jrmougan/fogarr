import type { HouseholdModule, ModuleSetInput } from "@fogarr/core/contract";
import { isModuleAllowed, NotFoundError, PolicyError, type ModuleId } from "@fogarr/core/kernel";
import { emit } from "@/core/events";
import type { HouseholdContext, ModuleLifecycle } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { discardMissedNotices } from "@/core/reminders";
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
    // Sin fila es «inactivo»: desactivarlo no tiene nada que escribir.
    if (existing ? existing.enabled === input.enabled : !input.enabled) return false;
    if (!existing) {
      await trx.insertInto("core_household_module").values({ moduleId: descriptor.id, enabled: true, ...stamp }).execute();
    } else {
      await trx.updateTable("core_household_module").set({ enabled: input.enabled, ...stamp }).where("moduleId", "=", descriptor.id).execute();
    }
    // En la misma transacción que el cambio (RF-NUC-57): si se deshace, no hay evento.
    // Desactivado, sus recordatorios quedan en pausa por sí solos; al volver no se avisa de lo
    // que tocaba mientras tanto (RF-NUC-57, RF-NUC-86).
    if (input.enabled) await discardMissedNotices(trx, ctx.now, descriptor.id);
    await emit(ctx, input.enabled ? "core.module.enabled" : "core.module.disabled", { moduleId: descriptor.id }, { tx: trx, summaryParams: { module: { i18n: descriptor.nameKey } } });
    return true;
  });

  const fresh = await options.reload();
  if (changed) {
    const lifecycle = options.lifecycle?.(descriptor.id);
    const hook = await (input.enabled ? lifecycle?.onEnable : lifecycle?.onDisable)?.();
    await hook?.(fresh.ctx);
  }
  const module = listHouseholdModules(fresh.ctx, fresh.source, options).items.find((item) => item.id === descriptor.id);
  if (!module) throw new NotFoundError("Módulo no encontrado");
  return module;
}
