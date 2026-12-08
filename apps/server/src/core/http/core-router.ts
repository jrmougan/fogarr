import { getServerMeta } from "@/core/config";
import { getHouseholdDetail, listHouseholdModules, type LoadedHouseholdContext } from "@/core/households";
import { api } from "./api";

function required(household: LoadedHouseholdContext | null): LoadedHouseholdContext {
  if (!household) throw new Error("Esta ruta no tiene contexto de hogar");
  return household;
}

/** Implementación de las rutas del núcleo. Un manejador no contiene lógica: llama a un servicio. */
export const coreRouter = api.core.router({
  meta: {
    get: api.core.meta.get.handler(({ context }) => getServerMeta(context.deps.config)),
  },
  households: {
    get: api.core.households.get.handler(({ context }) => {
      const { ctx, source } = required(context.household);
      return getHouseholdDetail(ctx, source, {
        descriptors: context.deps.descriptors,
        disabledModules: context.deps.config.disabledModules,
        translate: context.t,
      });
    }),
  },
  modules: {
    list: api.core.modules.list.handler(({ context }) => {
      const { ctx, source } = required(context.household);
      return listHouseholdModules(ctx, source, {
        descriptors: context.deps.descriptors,
        disabledModules: context.deps.config.disabledModules,
        translate: context.t,
      });
    }),
  },
});
