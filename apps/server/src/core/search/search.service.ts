import type { SearchQueryInput, SearchQueryOutput, SearchResult } from "@fogarr/core/contract";
import { entityRefKey, SEARCH_GROUP_ITEMS, SEARCH_MAX_LENGTH, SEARCH_PROVIDER_TIMEOUT_MS, ValidationError, type EntityRef, type ModuleDescriptor, type SearchProviderError } from "@fogarr/core/kernel";
import { sql, type KyselyPlugin, type PluginTransformQueryArgs, type PluginTransformResultArgs } from "kysely";
import { tenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { resolveEntities } from "@/core/entities";
import { logger, type HouseholdContext, type SearchQuery } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { searchConfig } from "./config";
import { CORE_SOURCES, type CoreHit } from "./core-sources";
import { toSearchQuery } from "@/core/text-search";

// Búsqueda en el hogar (docs/spec/01-nucleo.md, RF-NUC-120 a RF-NUC-122). Pregunta a los
// `providers.search` de los módulos activos y accesibles y a las fuentes del núcleo, cada uno con
// su plazo. NADA sale sin pasar por dos filtros que no dependen del proveedor: el
// `readPermission` de su entidad y el resolutor de esa entidad, que aplica la visibilidad de su
// módulo. `hasMore` se cuenta DESPUÉS de filtrar: no delata que haya algo que no se enseña.

export interface SearchOptions {
  translate: (key: string, params?: Record<string, string | number>) => string;
}

/**
 * Fuentes a la vez en TODO el proceso, no por búsqueda: cada una ocupa una conexión del `Pool` (10
 * por defecto), que es de todos. El hueco no se suelta hasta que su transacción ha terminado.
 */
const SLOTS = 4;
/** Plazos que puede esperar una fuente a que le toque: después se da por no contestada. */
const MAX_QUEUED_TIMEOUTS = 2;

type Group = SearchQueryOutput["groups"][number];

interface Source {
  id: string;
  moduleId: string;
  label: string;
  icon: string;
  search(ctx: HouseholdContext, query: SearchQuery, limit: number): Promise<CoreHit[]>;
  moreHref: ((text: string) => string) | undefined;
}

type Outcome = { source: Source; group: Group | null } | { source: Source; error: SearchProviderError };

export async function searchHousehold(ctx: HouseholdContext, input: SearchQueryInput, options: SearchOptions): Promise<SearchQueryOutput> {
  requirePermission(ctx, "core.search.use");
  const query = toSearchQuery(input.q.slice(0, SEARCH_MAX_LENGTH));
  if (query.words.length === 0) throw new ValidationError("Escribe al menos una palabra", { field: "q" });
  const limit = input.limit ?? SEARCH_GROUP_ITEMS;

  const outcomes = await askAll(sourcesFor(ctx, options), (source) => runSource(ctx, source, query, input.q.trim(), limit));
  const groups: Group[] = [];
  const errors: SearchQueryOutput["errors"] = [];
  for (const outcome of outcomes) {
    if ("error" in outcome) {
      errors.push({ id: outcome.source.id, moduleId: outcome.source.moduleId, code: outcome.error });
      // Solo la fuente y el código: nunca lo buscado.
      logger.warn({ source: outcome.source.id, code: outcome.error }, "fuente de la búsqueda sin respuesta");
    } else if (outcome.group) groups.push(outcome.group);
  }
  return { groups, errors };
}

/** Módulos en el orden del registro y, detrás, las fuentes del núcleo. */
function sourcesFor(ctx: HouseholdContext, { translate }: SearchOptions): Source[] {
  const { providers, descriptors } = searchConfig();
  const modules = providers.flatMap(({ moduleId, load }): Source[] => {
    const descriptor = descriptors.find((candidate) => candidate.id === moduleId);
    if (!descriptor || !ctx.canAccessModule(moduleId)) return [];
    let moreHref: Source["moreHref"];
    return [
      {
        id: moduleId,
        moduleId,
        label: translate(descriptor.nameKey),
        icon: descriptor.icon,
        async search(inTx, query, limit) {
          const provider = await load();
          moreHref = provider.moreHref?.bind(provider);
          const hits = await provider.search(inTx, query, limit, { translate });
          return hits.filter((hit) => readable(inTx, descriptor, hit.ref)).map(({ ref, title, subtitle }) => ({ ref, title, ...(subtitle === undefined ? {} : { subtitle }) }));
        },
        // Solo se conoce con el proveedor cargado.
        get moreHref() {
          return moreHref;
        },
      },
    ];
  });
  const core = CORE_SOURCES.filter((source) => ctx.can(source.permission)).map(
    (source): Source => ({
      id: source.id,
      moduleId: "core",
      label: translate(source.labelKey),
      icon: source.icon,
      search: (inTx, query, limit) => source.search(inTx, query, limit, { translate }),
      moreHref: source.moreHref,
    }),
  );
  return [...modules, ...core];
}

/** De otro módulo, de un tipo que no declara o sin su permiso de lectura: fuera, diga lo que diga el proveedor. */
function readable(ctx: HouseholdContext, descriptor: ModuleDescriptor, ref: EntityRef): boolean {
  if (ref.moduleId !== descriptor.id) return false;
  const entity = descriptor.entities.find((candidate) => candidate.type === ref.entityType);
  return entity !== undefined && (entity.readPermission === undefined || ctx.can(entity.readPermission));
}

/** Vencido el plazo, la fuente no puede empezar otra consulta: la transacción acaba enseguida. */
class DeadlinePlugin implements KyselyPlugin {
  constructor(private readonly expired: () => boolean) {}
  transformQuery({ node }: PluginTransformQueryArgs) {
    if (this.expired()) throw new SourceTimeoutError();
    return node;
  }
  transformResult({ result }: PluginTransformResultArgs) {
    return Promise.resolve(result);
  }
}
class SourceTimeoutError extends Error {}

const timeoutMsOf = () => searchConfig().providerTimeoutMs ?? SEARCH_PROVIDER_TIMEOUT_MS;

/**
 * Una fuente, con su plazo, en una transacción de solo lectura. Al vencer se responde sin ella y
 * lo que quedara en marcha se corta: la consulta, por `statement_timeout`; las siguientes, por
 * `DeadlinePlugin`. `settled` se cumple cuando la conexión ha vuelto al `Pool`.
 */
function runSource(ctx: HouseholdContext, source: Source, query: SearchQuery, typed: string, limit: number): { outcome: Promise<Outcome>; settled: Promise<void> } {
  const timeoutMs = timeoutMsOf();
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve({ source, error: "TIMEOUT" });
    }, timeoutMs);
  });
  const work = getRootDb()
    .transaction()
    .setAccessMode("read only")
    .execute(async (trx): Promise<Outcome> => {
      await sql`select set_config('statement_timeout', ${String(timeoutMs)}, true)`.execute(trx);
      const inTx: HouseholdContext = { ...ctx, db: tenantDb(trx.withPlugin(new DeadlinePlugin(() => expired)), ctx.householdId) };
      return { source, group: await toGroup(inTx, source, await source.search(inTx, query, limit + 1), typed, limit) };
    })
    .catch((error: unknown): Outcome => {
      if (error instanceof SourceTimeoutError || errorCode(error) === STATEMENT_TIMEOUT) return { source, error: "TIMEOUT" };
      // El mensaje puede llevar lo buscado o datos del hogar: solo la clase y el código del error.
      logger.warn({ source: source.id, error: error instanceof Error ? error.name : typeof error, sqlState: errorCode(error) }, "fallo en una fuente de la búsqueda");
      return { source, error: "FAILED" };
    })
    .finally(() => clearTimeout(timer));
  return { outcome: Promise.race([work, timeout]), settled: work.then(() => undefined) };
}

const STATEMENT_TIMEOUT = "57014";
const errorCode = (error: unknown): unknown => (typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined);

/** Los resultados con su icono y su ruta. Lo que no resuelve no existe para este miembro. */
async function toGroup(ctx: HouseholdContext, source: Source, hits: readonly CoreHit[], typed: string, limit: number): Promise<Group | null> {
  const refs = hits.flatMap((hit) => (hit.href === undefined ? [hit.ref] : []));
  const resolved = refs.length === 0 ? [] : (await resolveEntities(ctx, { refs })).items;
  const byRef = new Map(resolved.map((item) => [entityRefKey(item.ref as EntityRef), item]));
  const items = hits.flatMap((hit): SearchResult[] => {
    const found = byRef.get(entityRefKey(hit.ref));
    const href = hit.href ?? found?.href;
    if (href === undefined) return [];
    return [{ ref: hit.ref, title: hit.title, subtitle: hit.subtitle ?? null, icon: hit.icon ?? found?.icon ?? source.icon, href }];
  });
  if (items.length === 0) return null;
  const hasMore = items.length > limit;
  const { moreHref } = source;
  return {
    id: source.id,
    moduleId: source.moduleId,
    label: source.label,
    icon: source.icon,
    items: items.slice(0, limit),
    hasMore,
    moreHref: hasMore && moreHref ? `/h/${ctx.householdId}${moreHref(typed)}` : null,
  };
}

let freeSlots = SLOTS;
const queue: Array<() => void> = [];

async function takeSlot(): Promise<void> {
  if (freeSlots > 0) freeSlots -= 1;
  else await new Promise<void>((resolve) => queue.push(resolve));
}
/** El hueco pasa a quien espera, en orden de llegada. */
function releaseSlot(): void {
  const next = queue.shift();
  if (next) next();
  else freeSlots += 1;
}

/** Pregunta a todas, con `SLOTS` a la vez, y devuelve sus respuestas en el orden de entrada. */
async function askAll(sources: readonly Source[], run: (source: Source) => { outcome: Promise<Outcome>; settled: Promise<void> }): Promise<Outcome[]> {
  const latestStart = performance.now() + timeoutMsOf() * MAX_QUEUED_TIMEOUTS;
  return Promise.all(
    sources.map(async (source): Promise<Outcome> => {
      await takeSlot();
      if (performance.now() > latestStart) {
        releaseSlot();
        return { source, error: "TIMEOUT" };
      }
      const { outcome, settled } = run(source);
      void settled.finally(releaseSlot);
      return outcome;
    }),
  );
}
