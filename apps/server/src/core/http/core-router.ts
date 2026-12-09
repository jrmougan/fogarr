import { getServerMeta } from "@/core/config";
import { getHouseholdDetail, listHouseholdModules, type LoadedHouseholdContext } from "@/core/households";
import { completeSetup, getSetupStatus } from "@/core/setup";
import { getMe } from "@/core/users";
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
  setup: {
    status: api.core.setup.status.handler(() => getSetupStatus()),
    run: api.core.setup.run.handler(async ({ input, context }) => {
      const { deps } = context;
      const { output, setCookies } = await completeSetup(input, {
        descriptors: deps.descriptors,
        disabledModules: deps.config.disabledModules,
        hashPassword: deps.auth.hashPassword,
        signIn: deps.auth.signIn,
        personalHouseholdName: context.t("core.household.personal"),
        clientIp: context.clientIp,
        now: deps.now(),
      });
      for (const cookie of setCookies) context.responseHeaders.append("set-cookie", cookie);
      return output;
    }),
  },
  me: {
    get: api.core.me.get.handler(({ context }) => {
      // La cadena de guardas ya ha respondido 401 si no hay actor.
      if (!context.actor) throw new Error("Esta ruta exige un actor autenticado");
      return getMe(context.actor);
    }),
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
