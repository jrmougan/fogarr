import { z } from "zod";
import { isDomainError, type ModuleId } from "@fogarr/core/kernel";
import { listMyHouseholds, type LoadedHouseholdContext } from "@/core/households";
import { pickLocale } from "@/core/i18n";
import type { Actor, McpResource } from "@/core/kernel";
import { listHouseholds, NO_INPUT } from "./core-tools";
import { withReadableMoney } from "./money";
import { moduleFilter, protocolError, withHouseholdId, type GuardedRun, type McpCall, type McpDeps, type McpTarget } from "./run";

// Recursos de MCP (docs/spec/01-nucleo.md, RF-NUC-146): `fogarr://households`, del núcleo, y los de
// los módulos, uno por hogar. Leer uno pasa por las mismas guardas que una herramienta.

const JSON_MIME = "application/json";
const HOUSEHOLDS_URI = "fogarr://households";
/** Un id de hogar no lleva más que esto: cualquier otra cosa no es una URI de fogarr. */
const MODULE_URI = /^fogarr:\/\/households\/([A-Za-z0-9_-]{1,64})\/([a-z]+\/[a-z-]+)$/;

const HOUSEHOLDS = {
  name: "core_households",
  title: "Mis hogares",
  description: "Hogares de la persona con su id, tipo, estado, su rol y sus módulos activos. Lo mismo que devuelve core_list_households.",
};
const HOUSEHOLDS_TARGET: McpTarget = {
  kind: "resource",
  name: HOUSEHOLDS.name,
  moduleId: "core",
  household: false,
  onlyReads: true,
  input: { open: z.strictObject(NO_INPUT.shape), scoped: z.strictObject(NO_INPUT.shape) },
};
const HOUSEHOLD_INPUT = withHouseholdId({});

interface ListedBase {
  name: string;
  title: string;
  description: string;
  mimeType: string;
}
export type ListedResource = ListedBase & { uri: string };
export type ListedResourceTemplate = ListedBase & { uriTemplate: string };

export interface ResourceResult {
  [key: string]: unknown;
  contents: Array<{ uri: string; mimeType: string; text: string }>;
}

export interface ResourceCatalog {
  names: readonly string[];
  list(actor: Actor): Promise<ListedResource[]>;
  templates(actor: Actor): Promise<ListedResourceTemplate[]>;
  /** Lanza `McpError`, también si no existe. */
  read(uri: string, call: McpCall): Promise<ResourceResult>;
}

export function createResourceCatalog(deps: McpDeps, guarded: GuardedRun, modules: ReadonlyArray<{ moduleId: ModuleId; resources: readonly McpResource[] }>): ResourceCatalog {
  const entries = modules.flatMap(({ moduleId, resources }) => resources.map((resource) => ({ moduleId, resource, suffix: `${moduleId}/${resource.path}` })));
  const bySuffix = new Map(entries.map((entry) => [entry.suffix, entry]));
  const listed = ({ name, title, description }: { name: string; title: string; description: string }): ListedBase => ({ name, title, description, mimeType: JSON_MIME });

  /** Los hogares que ve la clave. Limitada a uno, lanza si la persona ya no es miembro. */
  async function households(actor: Actor): Promise<LoadedHouseholdContext[]> {
    const now = deps.now();
    const scope = actor.apiKey?.householdId ?? null;
    if (scope !== null) return [await deps.loadHouseholdContext(actor, scope, now)];
    const { items } = await listMyHouseholds(actor);
    const loaded = await Promise.all(
      items.map(({ id }) =>
        deps.loadHouseholdContext(actor, id, now).catch((error: unknown) => {
          // Ha dejado de verlo entre las dos consultas.
          if (isDomainError(error)) return null;
          throw error;
        }),
      ),
    );
    return loaded.filter((household) => household !== null);
  }

  return {
    names: [HOUSEHOLDS.name, ...entries.map(({ resource }) => resource.name)],
    async list(actor) {
      const visible = await households(actor);
      return [
        { ...listed(HOUSEHOLDS), uri: HOUSEHOLDS_URI },
        ...visible.flatMap(({ ctx }) =>
          entries
            .filter(({ moduleId, resource }) => ctx.canAccessModule(moduleId) && ctx.can(resource.permission))
            .map(({ resource, suffix }) => ({ ...listed(resource), title: `${resource.title} · ${ctx.household.name}`, uri: `${HOUSEHOLDS_URI}/${ctx.householdId}/${suffix}` })),
        ),
      ];
    },
    async templates(actor) {
      const { usable } = await moduleFilter(deps, actor);
      return entries.filter(({ moduleId, resource }) => usable(moduleId, resource.permission)).map(({ resource, suffix }) => ({ ...listed(resource), uriTemplate: `${HOUSEHOLDS_URI}/{householdId}/${suffix}` }));
    },
    async read(uri, call) {
      const [, householdId, suffix = ""] = MODULE_URI.exec(uri) ?? [];
      const entry = bySuffix.get(suffix);
      if (uri !== HOUSEHOLDS_URI && !entry) {
        const locale = pickLocale({ acceptLanguage: call.acceptLanguage, fallback: deps.defaultLocale });
        throw protocolError("resource", { code: "NOT_FOUND", message: deps.translator(locale)("errors.NOT_FOUND") });
      }
      const outcome = entry
        ? await guarded(
            { kind: "resource", name: entry.resource.name, moduleId: entry.moduleId, household: true, permission: entry.resource.permission, onlyReads: true, input: HOUSEHOLD_INPUT },
            { householdId },
            call,
            async ({ household, t, locale }) => {
              const { ctx } = household as LoadedHouseholdContext;
              return JSON.stringify(withReadableMoney((await entry.resource.read(ctx, { t, signal: call.signal })) ?? null, ctx.household.currency, locale));
            },
          )
        : await guarded(HOUSEHOLDS_TARGET, {}, call, async ({ coreCall }) => JSON.stringify(await listHouseholds(coreCall)));
      if (!outcome.ok) throw protocolError("resource", outcome.error);
      return { contents: [{ uri, mimeType: JSON_MIME, text: outcome.value }] };
    },
  };
}
