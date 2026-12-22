import type { HouseholdModule, ModuleSetInput } from "@fogarr/core/contract";
import { isModuleAllowed, NotFoundError, PolicyError } from "@fogarr/core/kernel";
import { syncCostCopies } from "@/core/costs";
import { emit } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { discardMissedNotices } from "@/core/reminders";
import { buildHouseholdContext, type HouseholdContextSource, type LoadedHouseholdContext } from "./context";
import type { ModuleLifecycleOf } from "./create";
import { listHouseholdModules, type ModuleListingOptions } from "./households.service";

export interface SetModuleOptions extends ModuleListingOptions {
  lifecycle: ModuleLifecycleOf | undefined;
  /** Las filas con las que se construyó `ctx`. */
  source: HouseholdContextSource;
  /** Vuelve a leer el contexto del hogar tras el cambio (módulos activos y permisos al día). */
  reload(): Promise<LoadedHouseholdContext>;
}

/**
 * Activa o desactiva un módulo en el hogar (RF-NUC-56 a RF-NUC-58). Desactivar nunca borra
 * datos: solo cambia la fila de `core_household_module`, y con ella la guarda de módulo de
 * la API (404), la navegación y los permisos. El `lifecycle` del módulo se ejecuta en la MISMA
 * transacción, con un contexto que ya ve el cambio: si falla, el módulo queda como estaba; y de
 * dos peticiones simultáneas solo una lo ejecuta. Un módulo desconocido o retirado en la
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
  await ctx.db.transaction(async (trx) => {
    const existing = await trx.selectFrom("core_household_module").select("enabled").where("moduleId", "=", descriptor.id).forUpdate().executeTakeFirst();
    // Sin fila es «inactivo»: desactivarlo no tiene nada que escribir.
    if (existing ? existing.enabled === input.enabled : !input.enabled) return;
    if (!existing) {
      const inserted = await trx
        .insertInto("core_household_module")
        .values({ moduleId: descriptor.id, enabled: true, ...stamp })
        .onConflict((conflict) => conflict.doNothing())
        .returning("moduleId")
        .executeTakeFirst();
      // Otra petición simultánea lo acaba de activar, y de preparar.
      if (!inserted) return;
    } else {
      await trx.updateTable("core_household_module").set({ enabled: input.enabled, ...stamp }).where("moduleId", "=", descriptor.id).execute();
    }
    // Lo que se editó en Gastos mientras tanto (RF-NUC-128): antes que nada, porque bloquea registros
    // del módulo y estos van siempre antes que los recordatorios.
    if (input.enabled) await syncCostCopies(trx, descriptor.id);
    // En la misma transacción que el cambio (RF-NUC-57): si se deshace, no hay evento.
    // Desactivado, sus recordatorios quedan en pausa por sí solos; al volver no se avisa de lo
    // que tocaba mientras tanto (RF-NUC-57, RF-NUC-86).
    if (input.enabled) await discardMissedNotices(trx, ctx.now, descriptor.id);
    await emit(ctx, input.enabled ? "core.module.enabled" : "core.module.disabled", { moduleId: descriptor.id }, { tx: trx, summaryParams: { module: { i18n: descriptor.nameKey } } });

    const lifecycle = options.lifecycle?.(descriptor.id);
    const hook = await (input.enabled ? lifecycle?.onEnable : lifecycle?.onDisable)?.();
    if (hook) {
      const modules = [...options.source.modules.filter((row) => row.moduleId !== descriptor.id), { moduleId: descriptor.id, enabled: input.enabled }];
      await hook(
        buildHouseholdContext(
          { ...options.source, modules },
          { actor: ctx.actor, db: trx, now: ctx.now, descriptors: options.descriptors, disabledModules: options.disabledModules },
        ),
      );
    }
  });

  const fresh = await options.reload();
  const module = listHouseholdModules(fresh.ctx, fresh.source, options).items.find((item) => item.id === descriptor.id);
  if (!module) throw new NotFoundError("Módulo no encontrado");
  return module;
}
