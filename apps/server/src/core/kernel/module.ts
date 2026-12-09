import type { AnyRouter } from "@orpc/server";
import type { EntityRef, ModuleDescriptor } from "@fogarr/core/kernel";
import type { Kysely } from "kysely";
import type { DB, WritableTable } from "@/core/db";
import type { HouseholdContext } from "./context";

/** Implementación del contrato de un módulo (`api/router.ts`). */
export type ModuleRouter = AnyRouter;

/**
 * Resuelve entidades de un tipo. `href` es opcional: la ruta canónica cuando depende del
 * padre (un repostaje dentro de su vehículo); si falta, vale `EntityDef.href` del
 * descriptor (02-arquitectura-modular.md, apartados 3.3 y 6.11).
 */
export type EntityResolver = (
  ctx: HouseholdContext,
  ids: string[],
) => Promise<Array<{ id: string; title: string; subtitle?: string; icon?: string; href?: string }>>;

export interface EventSubscription {
  /** Nombre del evento consumido, p. ej. "core.cost.updated". */
  event: string;
  handler: () => Promise<(ctx: HouseholdContext, payload: unknown) => Promise<void>>;
  /** Por defecto cada suscriptor se ejecuta como trabajo pg-boss. */
  mode?: "job" | "inline";
}

export interface JobDef {
  /** "<ownerId>.<nombre>". */
  name: string;
  cron?: string;
  handler: () => Promise<(payload: unknown) => Promise<void>>;
}

export interface CalendarItem {
  /** Estable: "<moduleId>:<entityType>:<entityId>[:sufijo]". */
  id: string;
  title: string;
  /** "YYYY-MM-DD" (día completo)… */
  date: string;
  /** …o instantes ISO. */
  startsAt?: string;
  endsAt?: string;
  ref: EntityRef;
  kind: string;
  icon?: string;
  memberIds?: string[];
}

export interface CalendarProvider {
  list(ctx: HouseholdContext, range: { from: string; to: string }): Promise<CalendarItem[]>;
}

export interface SearchProvider {
  search(
    ctx: HouseholdContext,
    query: string,
    limit: number,
  ): Promise<Array<{ ref: EntityRef; title: string; subtitle?: string }>>;
}

/** Puerto que implementa SOLO `expenses` (02-arquitectura-modular.md, apartado 6.8). */
export interface CostProvider {
  create(ctx: HouseholdContext, cost: CostRecord, attachmentIds: string[]): Promise<{ providerRefId: string }>;
  update(ctx: HouseholdContext, cost: CostRecord): Promise<void>;
  remove(ctx: HouseholdContext, providerRefId: string): Promise<void>;
  describe(
    ctx: HouseholdContext,
    providerRefIds: string[],
  ): Promise<Array<{ providerRefId: string; href: string; settled: boolean; splitSummary: string }>>;
  editHref(providerRefId: string): string;
}

export interface CostRecord {
  id: string;
  source: EntityRef;
  subject: EntityRef;
  amountCents: number;
  currency: string;
  date: string;
  description: string;
  categoryHint: string | null;
  paidByMemberId: string | null;
}

/** Registra las herramientas MCP del módulo (`<moduleId>_<verbo>_<objeto>`). */
export type McpToolRegistrar = (server: unknown) => void;

export interface HouseholdExporter {
  export(ctx: HouseholdContext, sink: unknown): Promise<void>;
  summary?(ctx: HouseholdContext): Promise<{ hasMonetaryData: boolean }>;
}

export interface SyncChange {
  entityType: string;
  id: string;
  op: "UPSERT" | "DELETE";
  data?: unknown;
}

/** Solo módulos con `offline.level = "replica"`. */
export interface SyncProvider {
  /** = id del módulo. */
  scope: string;
  entityTypes: string[];
  load(ctx: HouseholdContext, entityType: string, ids: string[]): Promise<unknown[]>;
  snapshot(ctx: HouseholdContext, cursor?: string): Promise<{ changes: SyncChange[]; nextCursor?: string }>;
}

/**
 * Datos de sistema idempotentes (categorías, catálogos), ejecutados en cada arranque.
 * Reciben el Kysely SIN acotar porque escriben filas globales (`householdId` nulo); es el
 * único punto en el que un módulo lo toca, y solo para sus propios catálogos.
 */
export type SeedFn = (deps: { db: Kysely<DB> }) => Promise<void>;

/**
 * Manifiesto de servidor de un módulo (02-arquitectura-modular.md, apartado 3.3).
 * No ejecuta nada al importarse: son datos y referencias perezosas.
 */
export interface ServerModuleManifest {
  descriptor: ModuleDescriptor;
  /** Tablas propiedad del módulo (`<id>_*`), todas de hogar o catálogos. */
  tables: WritableTable[];
  /** Implementación del contrato del módulo (`api/router.ts`). */
  router: () => Promise<ModuleRouter>;
  /** Uno por cada `entities[].type`. */
  resolvers: Record<string, () => Promise<EntityResolver>>;
  consumes?: EventSubscription[];
  jobs?: JobDef[];
  providers?: {
    calendar?: () => Promise<CalendarProvider>;
    search?: () => Promise<SearchProvider>;
    /** Solo `expenses`. */
    costs?: () => Promise<CostProvider>;
    mcp?: () => Promise<McpToolRegistrar>;
    export?: () => Promise<HouseholdExporter>;
    /** Solo módulos con offline.level = "replica". */
    sync?: () => Promise<SyncProvider>;
  };
  seed?: () => Promise<SeedFn>;
  lifecycle?: ModuleLifecycle;
}

/** Lo que un módulo ejecuta al activarse o desactivarse en un hogar. Debe ser idempotente. */
export interface ModuleLifecycle {
  onEnable?: () => Promise<(ctx: HouseholdContext) => Promise<void>>;
  onDisable?: () => Promise<(ctx: HouseholdContext) => Promise<void>>;
}
