import type { AnyRouter } from "@orpc/server";
import type { EntityRef, HouseholdStatus, HouseholdType, ModuleDescriptor } from "@fogarr/core/kernel";
import type { Kysely } from "kysely";
import type { DB, TenantDb, WritableTable } from "@/core/db";
import type { Actor, HouseholdContext } from "./context";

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

/**
 * Lo que recibe un suscriptor de un evento (02-arquitectura-modular.md, apartado 6.11). No es
 * un `HouseholdContext`: la entrega ocurre después de la petición, sin miembro ni permisos
 * (el actor de sistema está sin decidir). `db` es el cliente acotado al hogar del evento.
 */
export interface EventDelivery<TPayload = unknown> {
  /** Identificador de ESTA entrega (evento + suscriptor); el mismo en cada reintento. */
  id: string;
  event: string;
  householdId: string;
  /** Ya validado con el esquema del evento al emitirse. */
  payload: TPayload;
  /** Quién originó el evento. */
  actor: { kind: Actor["kind"]; memberId: string | null };
  occurredAt: Date;
  /** Cliente acotado al hogar del evento. */
  db: TenantDb;
  now: Date;
}

/** Debe ser IDEMPOTENTE: la entrega es «al menos una vez» y sin orden garantizado. */
export type EventHandler = (delivery: EventDelivery) => Promise<void>;

export interface EventSubscription {
  /** Nombre del evento consumido, p. ej. "core.cost.updated". */
  event: string;
  handler: () => Promise<EventHandler>;
  /**
   * `job` (por defecto): un trabajo de la cola `event.<evento>.<módulo>`, con reintentos.
   * `inline`: en el proceso, una sola vez; si falla se registra y no se reintenta.
   */
  mode?: "job" | "inline";
}

/** Lo que un trabajo sabe de la ejecución en curso (02-arquitectura-modular.md, apartado 6.11). */
export interface JobRun {
  /** Identificador del trabajo en la cola. */
  id: string;
  /** Número de intento, desde 1. */
  attempt: number;
  /** Se aborta cuando el proceso se apaga y el trabajo no ha terminado dentro del plazo. */
  signal: AbortSignal;
  /** El instante de esta ejecución. Un trabajo no llama a `new Date()` por su cuenta. */
  now: Date;
}

/**
 * Manejador de un trabajo. Debe ser IDEMPOTENTE: puede repetirse tras un fallo o un apagado.
 * `payload` son solo identificadores y parámetros: nunca secretos, tokens ni contenido.
 */
export type JobHandler = (payload: unknown, run: JobRun) => Promise<void>;

export interface JobDef {
  /** "<ownerId>.<nombre>". */
  name: string;
  /** Expresión cron de cinco campos, en la zona horaria del proceso (`TZ`). Sin ella, el trabajo solo se encola. */
  cron?: string;
  handler: () => Promise<JobHandler>;
  /** Reintentos tras el primer fallo, con espera creciente. Por defecto, 3. */
  retryLimit?: number;
  /** Espera antes del primer reintento, en segundos (se duplica en cada uno). Por defecto, 30. */
  retryDelaySeconds?: number;
  /** Tiempo máximo de una ejecución antes de darla por perdida y reintentarla. Por defecto, 900 s. */
  expireInSeconds?: number;
  /**
   * Como mucho UNA ejecución en cola o en curso en toda la instancia, también con varios
   * procesos. Por defecto, `true` si lleva `cron`.
   */
  exclusive?: boolean;
  /** Si el servidor estaba parado a su hora, se ejecuta una vez al volver. Por defecto, `false`. */
  catchUp?: boolean;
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

/**
 * Lo que un proveedor de exportación recibe (RF-NUC-134). NO es un `HouseholdContext`: la
 * exportación la genera un trabajo, sin petición ni `can()` (docs/decisiones/0012). `memberId`
 * es la persona que la pidió: el ZIP solo lo descarga ella, y lo que ella no puede ver (una
 * lista privada ajena) no se escribe NI se deja constancia de que existe.
 */
export interface HouseholdExportScope {
  householdId: string;
  household: { id: string; type: HouseholdType; status: HouseholdStatus; timezone: string; currency: string };
  memberId: string;
  /**
   * Cliente acotado al hogar, dentro de UNA transacción `REPEATABLE READ` de solo lectura: todos
   * los proveedores ven la misma instantánea aunque alguien esté escribiendo.
   */
  db: TenantDb;
  now: Date;
}

/** Dónde escribe un proveedor: el fichero `<moduleId>.json` del ZIP, en flujo. */
export interface ExportSink {
  /** Escribe una colección completa. Las filas se consumen de una en una: nunca se cargan todas. */
  collection(name: string, rows: AsyncIterable<object> | Iterable<object>): Promise<void>;
  /**
   * Declara entidades ya exportadas. El núcleo añade los adjuntos enlazados a ellas y los
   * recordatorios y costes que las nombran; lo que cuelgue de una entidad NO declarada no sale.
   */
  entities(entityType: string, ids: readonly string[]): void;
  /**
   * Declara entidades que EXISTEN pero quien exporta no puede ver. No se escribe en ningún sitio
   * que existan: solo sirve para quitar de la actividad lo que se anotó cuando aún eran de todos
   * (una lista del hogar que después pasó a privada).
   */
  hidden(entityType: string, ids: readonly string[]): void;
}

/** Qué pasa con una tabla en la exportación. Omitirla exige escribir el motivo. */
export type ExportTableDecision = "exported" | { omitted: string };

/** Exportación de un módulo. Se suele crear con `tableExporter` de `@/core/export`. */
export interface HouseholdExporter {
  /** Versión del formato de `<moduleId>.json`: sube cuando un lector antiguo dejaría de entenderlo. */
  formatVersion: number;
  /** Decisión sobre CADA tabla del manifiesto (lo comprueba `registry.test.ts`). */
  tables: Readonly<Partial<Record<WritableTable, ExportTableDecision>>>;
  export(scope: HouseholdExportScope, sink: ExportSink): Promise<void>;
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
