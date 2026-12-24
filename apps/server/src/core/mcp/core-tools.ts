import { z } from "zod";
import type { ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";
import { SERVER_VERSION } from "@/core/config";
import { listHouseholdModules, listMembers, listMyHouseholds, type LoadedHouseholdContext } from "@/core/households";
import type { Translate } from "@/core/i18n";
import type { Actor } from "@/core/kernel";
import { getMe } from "@/core/users";

// Herramientas del núcleo (docs/spec/01-nucleo.md, RF-NUC-145). Solo lectura; las de
// recordatorios están en `reminder-tools.ts`. Las de calendario y búsqueda llegarán con sus
// servicios.

export interface CoreToolCall {
  actor: Actor;
  t: Translate;
  descriptors: readonly ModuleDescriptor[];
  disabledModules: readonly ModuleId[];
  load(householdId: string): Promise<LoadedHouseholdContext>;
}

export interface CoreTool {
  name: string;
  title: string;
  description: string;
  /** `true`: es de un hogar y el núcleo le añade `householdId`. */
  household: boolean;
  permission?: string;
  run(call: CoreToolCall, household: LoadedHouseholdContext | null): Promise<unknown>;
}

export const NO_INPUT = z.object({});

const enabledModules = (call: CoreToolCall, loaded: LoadedHouseholdContext) =>
  listHouseholdModules(loaded.ctx, loaded.source, { descriptors: call.descriptors, disabledModules: call.disabledModules, translate: call.t })
    .items.filter((module) => module.enabled && loaded.ctx.canAccessModule(module.id as ModuleId))
    .map((module) => ({ id: module.id, name: module.name }));

/** Salida de `core_list_households` y del recurso `fogarr://households` (RF-NUC-146). */
export async function listHouseholds(call: CoreToolCall) {
  const { items } = await listMyHouseholds(call.actor);
  return {
    items: await Promise.all(
      items.map(async (item) => ({
        id: item.id,
        name: item.name,
        type: item.type,
        status: item.status,
        role: item.role,
        memberCount: item.memberCount,
        modules: enabledModules(call, await call.load(item.id)),
      })),
    ),
  };
}

export const coreTools: readonly CoreTool[] = [
  {
    name: "core_ping",
    title: "Comprobar la conexión",
    description: "Comprueba la conexión y dice quién eres: la persona a la que pertenece la clave, a qué hogar está limitada (null: vale para todos los suyos) y la versión del servidor.",
    household: false,
    async run({ actor }) {
      const me = await getMe(actor);
      const scope = actor.apiKey?.householdId ?? null;
      return {
        user: { id: me.id, name: me.name },
        keyScope: { household: scope === null ? null : (me.households.find((household) => household.id === scope) ?? null) },
        serverVersion: SERVER_VERSION,
      };
    },
  },
  {
    name: "core_list_households",
    title: "Mis hogares",
    description: "Hogares de la persona con su id, tipo, estado, su rol y sus módulos activos. Empieza por aquí para saber el householdId que piden las demás herramientas.",
    household: false,
    run: (call) => listHouseholds(call),
  },
  {
    name: "core_get_household",
    title: "Un hogar y sus miembros",
    description: "Un hogar con su moneda, zona horaria, módulos activos y miembros activos (memberId, nombre y rol). Los memberId son los que usan los gastos, los pagos y las listas. `me` es el miembro en cuyo nombre actúas.",
    household: true,
    permission: "core.household.read",
    async run(call, loaded) {
      if (!loaded) throw new Error("core_get_household necesita un hogar");
      const { ctx } = loaded;
      const members = await listMembers(ctx, {});
      return {
        id: ctx.household.id,
        name: ctx.household.name,
        type: ctx.household.type,
        status: ctx.household.status,
        currency: ctx.household.currency,
        timezone: ctx.household.timezone,
        me: { memberId: ctx.member.id, role: ctx.member.role },
        modules: enabledModules(call, loaded),
        members: members.items.map((member) => ({ memberId: member.id, name: member.displayName, role: member.role })),
      };
    },
  },
];
