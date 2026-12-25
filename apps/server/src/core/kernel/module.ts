import type { AnyRouter } from "@orpc/server";
import type { EntityRef, HouseholdStatus, HouseholdType, ModuleDescriptor } from "@fogarr/core/kernel";
import type { AliasableExpression, ExpressionBuilder, Kysely, SelectQueryNode } from "kysely";
import type { z } from "zod";
import type { DB, TenantDatabase, TenantDb, WritableTable } from "@/core/db";
import type { Actor, HouseholdContext } from "./context";
import type { Translate } from "@/core/i18n";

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

/**
 * Un elemento que un módulo aporta a la agenda del hogar (02-arquitectura-modular.md, apartado
 * 6.6; RF-NUC-100). NUNCA lo que ya es un recordatorio del núcleo: eso lo pone el núcleo. Lo
 * que no cumpla estas reglas (id sin el prefijo del módulo, `ref` de otro módulo, fecha no
 * válida o fuera del rango pedido) se descarta sin error.
 */
export type CalendarItem = {
  /** Estable y único en el hogar: "<moduleId>:<entityType>:<entityId>[:sufijo]". */
  id: string;
  /** Día (de inicio) en la zona del hogar, "YYYY-MM-DD". Sin `startsAt`, es de día completo. */
  date: string;
  /** Instantes ISO con zona; `startsAt` cae en `date`. */
  startsAt?: string | undefined;
  endsAt?: string | undefined;
  ref: EntityRef;
  /** "<moduleId>.<clave>": "vehicles.service", "expenses.recurring"… */
  kind: string;
  /** Icono propio; sin él, el del módulo. */
  icon?: string | undefined;
  /** Miembros implicados; vacío o sin él, de todos (y fuera de «solo lo mío»). */
  memberIds?: readonly string[] | undefined;
  /**
   * Importe asociado, en céntimos. NUNCA dentro del título: la agenda lo formatea aparte. El
   * proveedor lo omite si el miembro no puede verlo.
   */
  amount?: { cents: number; currency: string } | undefined;
  /** Ya ocurrió (un trabajo hecho): sale en la agenda, pero no en «Próximamente». */
  done?: boolean | undefined;
} & (
  | { title: string; titleKey?: undefined; titleParams?: undefined }
  /** Clave i18n del módulo: se traduce al idioma de la petición. */
  | { title?: undefined; titleKey: string; titleParams?: Record<string, string | number> | undefined }
);

/**
 * Proveedor de la agenda de un módulo (`providers.calendar`). El núcleo solo lo llama si el
 * módulo está activo y el miembro tiene acceso a él (RF-NUC-36); el proveedor aplica además
 * los permisos de sus entidades con `ctx`. Se consulta en paralelo con los demás con un plazo
 * de 2 s (RF-NUC-104): pasado ese plazo `signal` se aborta y su resultado se ignora.
 * `range` son días de la zona del hogar, ambos incluidos.
 */
export interface CalendarProvider {
  list(ctx: HouseholdContext, range: { from: string; to: string }, options: { signal: AbortSignal }): Promise<CalendarItem[]>;
}

/** Lo buscado, ya preparado. Se compara con `matchesSearch` de `@/core/search`, nunca a mano. */
export interface SearchQuery {
  /** Minúsculas, sin tildes y con los espacios colapsados (`normalizeText`). */
  text: string;
  /** Las palabras de `text`: un resultado las contiene TODAS, en cualquier orden y campo. */
  words: readonly string[];
}

export interface SearchHit {
  ref: EntityRef;
  title: string;
  /** Sin importes ni datos delicados: de dónde es («Coche», «En la lista Compra»). */
  subtitle?: string;
}

/**
 * Búsqueda de un módulo (RF-NUC-120; 02-arquitectura-modular.md, 6.11). El núcleo solo la llama
 * con el módulo activo y accesible, y vuelve a pasar cada resultado por `readPermission` y por el
 * resolutor de su entidad: lo que ese no devuelve, no sale. Aun así, el proveedor filtra EN LA
 * CONSULTA lo que el miembro no ve: si no, el límite se gastaría en resultados que se descartan.
 */
export interface SearchProvider {
  /** Decisión sobre CADA `entities[].type`: se busca, o por qué no (lo comprueba `registry.test.ts`). */
  entities: Readonly<Record<string, "searched" | { omitted: string }>>;
  /**
   * Como mucho `limit` resultados, los mejores primero. `ctx.db` es una transacción de solo
   * lectura con el plazo del núcleo: las consultas van una detrás de otra, no en paralelo.
   */
  search(ctx: HouseholdContext, query: SearchQuery, limit: number, options: { translate: Translate }): Promise<SearchHit[]>;
  /** Pantalla del módulo con todos los resultados, relativa a `/h/{householdId}`. Sin ella no hay «Ver más». */
  moreHref?(text: string): string;
}

/** Lo que un coste comparte con su gasto y se sincroniza en los dos sentidos. */
export interface CostSharedFields {
  amountCents: number;
  date: string;
  description: string;
  paidByMemberId: string;
}

/**
 * Puerto que implementa SOLO `expenses` (02-arquitectura-modular.md, apartado 6.8). Lo llama
 * `@/core/costs`, siempre con `ctx.db` DENTRO de la transacción de la operación y con el
 * bloqueo del origen tomado (`lockCostSource`). Con el módulo inactivo solo se llama a `release`.
 *
 * `create` y `update` rechazan con `PolicyError` o `ForbiddenError`, y el núcleo deshace lo que
 * hubieran escrito. Si rechaza `create`, el coste se guarda sin enlazar, con aviso (RF-NUC-129);
 * si rechaza `update`, el coste tampoco cambia: `COST_LOCKED_*` revierte la operación (RF-NUC-128).
 * Cualquier otro error también la revierte.
 */
export interface CostProvider {
  /**
   * Crea el gasto. Si ya hay uno con ese `source`, lo devuelve tal cual con `existed: true`.
   * `attachmentIds`: solo la factura o el ticket (`EntityDef.costReceiptRoles`).
   */
  create(ctx: HouseholdContext, cost: CostRecord, attachmentIds: string[]): Promise<{ providerRefId: string; existed: boolean }>;
  /**
   * Bloquea un gasto ya creado para imputarlo o dejar de imputarlo (RF-NUC-174) y lo devuelve. Con las
   * reglas de editarlo: 404 si no existe en el hogar, `ForbiddenError` o `PolicyError` si el
   * miembro no puede editar ESE gasto ahora. No lo cambia.
   */
  claim(ctx: HouseholdContext, providerRefId: string): Promise<CostSharedFields & { currency: string; origin: EntityRef | null }>;
  /** Cambia en el gasto SOLO los campos de `changes`: lo demás puede haberse retocado en él. */
  update(ctx: HouseholdContext, providerRefId: string, changes: Partial<CostSharedFields>): Promise<void>;
  /**
   * El coste desaparece. Borra el gasto, salvo que esté liquidado, que el hogar o el permiso
   * del miembro no lo admitan o que `keep` sea `true`: entonces lo conserva y vacía su
   * procedencia. No rechaza por ninguna de esas causas.
   */
  remove(ctx: HouseholdContext, providerRefId: string, options?: { keep?: boolean }): Promise<{ deleted: boolean }>;
  /**
   * El origen desaparece y el coste no estaba enlazado, o el proveedor está desactivado: si
   * queda un gasto con ese origen, lo conserva y vacía su procedencia, para que no apunte a una
   * entidad borrada. Se llama también con el módulo desactivado en el hogar; nunca rechaza.
   */
  release(ctx: HouseholdContext, source: EntityRef): Promise<{ released: boolean }>;
  /**
   * Cómo pintar los gastos enlazados. Las rutas son relativas a `/h/{householdId}`, como
   * `EntityDef.href`; `editHref` es nula si quien mira no puede editarlo. Lo que el miembro
   * no puede ver no viene.
   */
  describe(
    ctx: HouseholdContext,
    providerRefIds: string[],
    t: Translate,
  ): Promise<Array<{ providerRefId: string; href: string; editHref: string | null; settled: boolean; splitSummary: string; /** Documentos que se irían con él si lo borrara este miembro; 0 si `remove` lo conservaría. */ documentCount: number }>>;
}

/**
 * Puerto que implementa SOLO `lists` (02-arquitectura-modular.md, apartado 6.15; RF-NUC-170 y
 * RF-NUC-171, RF-LIS-36). Lo llama `@/core/list-proposals`: el núcleo guarda la propuesta y este
 * proveedor aporta los destinos y añade el elemento. Ni el módulo de origen conoce Listas ni
 * Listas conoce el módulo de origen.
 */
export interface ListTargetProvider {
  /** Permiso del módulo para VER las propuestas (`lists.list.read`). */
  readonly readPermission: string;
  /** Permiso del módulo para DECIDIRLAS: aceptar y descartar (`lists.item.create`). */
  readonly decidePermission: string;
  /**
   * Las listas a las que el miembro puede añadir una propuesta (RF-LIS-36 CA2), en el orden del
   * índice, con una sola `isDefault`. Vacío sin `decidePermission`. Nunca una lista que no ve.
   */
  listTargets(ctx: HouseholdContext): Promise<Array<{ listId: string; name: string; isDefault: boolean }>>;
  /**
   * Añade UN elemento como si lo escribiera quien confirma (autor, permisos, visibilidad,
   * límites, pasillo, revisión, `recordChanges` y eventos de cualquier alta). `ctx.db` es YA la
   * transacción del núcleo: no abre otra. Sin `listId`, en la predeterminada. Una lista que no
   * es un destino para este miembro (no existe, de otro hogar, privada ajena, archivada, que no
   * es de compra), o ninguna lista posible: 404 `LIST_NOT_FOUND`. Sin permiso, `ForbiddenError`.
   * `href`: ruta del elemento relativa a `/h/{householdId}`.
   */
  addItem(ctx: HouseholdContext, input: { listId?: string | undefined; text: string; quantity?: string | null | undefined; note?: string | null | undefined }): Promise<{ itemRef: EntityRef; href: string }>;
  /**
   * Bloquea, siempre en el mismo orden, las listas a las que se va a añadir (sin id, la
   * predeterminada). La llama quien añade VARIAS propuestas en una transacción, antes de la
   * primera: `addItem` deja tomado el hogar y pedir después otra lista cruzaría el orden de una
   * escritura normal de Listas. Los mismos errores que `addItem`.
   */
  lockTargets(ctx: HouseholdContext, listIds: ReadonlyArray<string | undefined>): Promise<void>;
  /** ¿Ve el miembro estos elementos? Devuelve los identificadores visibles (los demás, ni existen para él). */
  visibleItems(ctx: HouseholdContext, itemIds: readonly string[]): Promise<Set<string>>;
}

/**
 * Entidades del módulo a las que se puede imputar un gasto ya creado (RF-NUC-174). Obligatorio si
 * alguna declara `costAllocationPermission`. El núcleo solo lo llama si el miembro tiene ese permiso
 * y el de ver costes, y resuelve después lo devuelto con el resolutor del módulo.
 */
export interface CostTargetProvider {
  /** Ids que casan con el texto (vacío: todas), en el orden en que se ofrecen; sin las retiradas o archivadas. */
  search(ctx: HouseholdContext, input: { entityType: string; query: string; limit: number }): Promise<string[]>;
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

/** Subconsulta que devuelve una columna `id` (Kysely no exporta el tipo de sus `select`). */
export interface IdSubquery extends AliasableExpression<{ id: string }> {
  get isSelectQueryBuilder(): true;
  toOperationNode(): SelectQueryNode;
}

/** Quién ve las entidades de un tipo que no ve todo el hogar. */
export interface EntityVisibility {
  /**
   * Subconsulta con los identificadores que ve el miembro, para filtrar una consulta del núcleo.
   * La escribe el módulo con su regla de siempre y enumera lo que SÍ se ve. No mira permisos ni si
   * el módulo está activo: de eso se ocupa quien la usa.
   */
  visibleIds(eb: ExpressionBuilder<TenantDatabase, "core_activity">, memberId: string): IdSubquery;
  /** Subconsulta con las que ve AHORA todo el hogar: de las demás no queda rastro en la actividad. */
  householdIds(eb: ExpressionBuilder<TenantDatabase, "core_activity">): IdSubquery;
  /**
   * Evento auditado que dice que la entidad se borró cuando la veía todo el hogar. Lo que se
   * anotó sobre ella se sigue viendo solo si ese evento consta.
   */
  deletedEvent?: string;
}

/**
 * Visibilidad por tipo de entidad (clave: `entities[].type`). Solo la declaran los módulos con
 * entidades que no ve todo el hogar; sin ella, todo el que ve el módulo ve sus entidades.
 */
export type VisibilityProvider = Readonly<Record<string, EntityVisibility>>;

/**
 * Dónde usa un módulo los contactos de la agenda (02-arquitectura-modular.md, 6.12;
 * RF-NUC-166). `count` alimenta el aviso al borrar y se consulta SIEMPRE, también con el
 * módulo desactivado o sin acceso del miembro: devuelve un número y no revela qué registros
 * son. `list` solo se consulta con el módulo activo y accesible; devuelve las entidades que
 * enlazan el contacto (el núcleo las resuelve, y lo que el resolutor no devuelve no sale).
 * Ambas leen con `ctx.db`.
 */
export interface ContactUsageProvider {
  count(ctx: HouseholdContext, contactId: string): Promise<number>;
  list(ctx: HouseholdContext, contactId: string, page: { cursor?: string | undefined; limit: number }): Promise<EntityRef[]>;
}

/** Lo que el servidor MCP entrega a un recurso o a un *prompt* además del contexto de hogar. */
export interface McpRun {
  /** Traductor al idioma de la petición (o, sin él, al del hogar). */
  t(key: string, params?: Record<string, string | number>): string;
  /** Se aborta si el cliente corta la petición. */
  signal: AbortSignal;
}

/** Lo que recibe una herramienta. */
export interface McpToolRun extends McpRun {
  /**
   * cuid2 DETERMINISTA para el `id` de cliente de lo que la herramienta crea: el mismo para la
   * misma persona, hogar, herramienta, `idempotencyKey` y `suffix`. Con él, un reintento no
   * duplica aunque el proceso muriese antes de guardar la respuesta. `undefined` si la llamada
   * no trae `idempotencyKey`.
   */
  clientId(suffix?: string | number): string | undefined;
}

/**
 * Una herramienta MCP de hogar (docs/spec/01-nucleo.md, RF-NUC-144). La declara el módulo en
 * `mcp/tools.ts` con `defineMcpTool` de `@/core/mcp`. El núcleo hace TODO lo demás: añade
 * `householdId` (y `idempotencyKey` en las escrituras), valida la entrada, carga el contexto de
 * hogar, comprueba módulo y permiso, aplica la idempotencia, traduce los errores y añade a cada
 * importe en céntimos su texto legible.
 */
export interface McpTool<TInput extends z.ZodObject = z.ZodObject> {
  /** `<moduleId>_<verbo>_<objeto>` en snake_case. */
  name: string;
  title: string;
  /** Para el modelo: qué hace, cuándo usarla, unidades. En español. */
  description: string;
  /** `read` no cambia nada; `write` crea o edita; `destructive` borra o no se puede deshacer. */
  access: "read" | "write" | "destructive";
  /**
   * Solo en escrituras. `required`: repetirla duplicaría (altas), así que exige
   * `idempotencyKey`. `optional` (por defecto): repetirla deja lo mismo.
   */
  idempotencyKey?: "required" | "optional";
  /** El mismo permiso que su ruta del contrato: el servicio comprueba además los suyos. */
  permission: string;
  /** Sale de la instancia (p. ej. un proveedor de OCR). */
  openWorld?: boolean;
  /** Sin `householdId` ni `idempotencyKey`: los añade el núcleo. Una clave desconocida se rechaza. */
  input: TInput;
  /** Llama a UN servicio (o a varios) con `ctx`; nunca consulta la base de datos por su cuenta. */
  handler(ctx: HouseholdContext, input: z.output<TInput>, run: McpToolRun): Promise<unknown>;
}

/**
 * Un recurso MCP de hogar (docs/spec/01-nucleo.md, RF-NUC-146): datos de solo lectura con dirección
 * propia, `fogarr://households/{householdId}/<moduleId>/<path>`. Lo declara el módulo en
 * `mcp/resources.ts` con `defineMcpResource` de `@/core/mcp`. El núcleo carga el hogar, comprueba
 * módulo y permiso, traduce los errores y entrega la respuesta como JSON con los importes legibles.
 */
export interface McpResource {
  /** `<moduleId>_<objeto>` en snake_case. Estable: identifica el recurso, no el hogar. */
  name: string;
  title: string;
  /** Para el modelo: qué contiene. En español. */
  description: string;
  /** Último tramo de su URI, en kebab-case: `budget-summary`. */
  path: string;
  /** El mismo permiso que la ruta equivalente del contrato. */
  permission: string;
  /** Llama a UN servicio de lectura con `ctx`; no escribe nada. */
  read(ctx: HouseholdContext, run: McpRun): Promise<unknown>;
}

/**
 * Un *prompt* MCP de hogar (RF-NUC-146): un texto que guía al agente por varias herramientas. Lo
 * declara el módulo en `mcp/prompts.ts` con `defineMcpPrompt` de `@/core/mcp`. El núcleo añade
 * `householdId` y hace lo mismo que con una herramienta: entrada, hogar, módulo, permiso y errores.
 */
export interface McpPrompt<TInput extends z.ZodObject = z.ZodObject> {
  /** `<moduleId>_<nombre>` en snake_case. */
  name: string;
  title: string;
  /** Para quien lo elige: qué hace. En español. */
  description: string;
  /** Permiso para pedirlo. Las herramientas que nombre comprueban además los suyos. */
  permission: string;
  /**
   * Sin `householdId`. Cada campo es un texto (MCP no admite otra cosa) y acaba dentro del
   * *prompt*: se acota con un patrón o una lista de valores, nunca texto libre.
   */
  input: TInput;
  /** El texto. No escribe nada y no copia en él textos escritos por miembros (nombres, notas). */
  build(ctx: HouseholdContext, input: z.output<TInput>, run: McpRun): Promise<string> | string;
}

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

/** Dónde guarda un módulo la copia del importe del coste de un tipo de registro (RF-NUC-128). */
export interface CostCopy {
  /** Importe guardado de esos registros; con `lock`, bloqueados hasta el final de la transacción. */
  read(db: TenantDb, ids: readonly string[], options: { lock: boolean }): Promise<Array<{ id: string; amountCents: number | null }>>;
  /** Pone el importe, y lo que dependa de él, en un registro ya bloqueado. Sin tocar `updatedAt`. */
  write(tx: TenantDb, id: string, amountCents: number): Promise<void>;
}
/** Una por cada `entities[].type` con `costable: true`. */
export type CostCopies = Readonly<Record<string, CostCopy>>;

/** Una entidad tal como la ve el miembro que sincroniza, con el esquema de salida del contrato. */
export interface SyncEntity {
  entityType: string;
  id: string;
  data: unknown;
}

/**
 * Lo que un módulo de nivel `replica` aporta a la sincronización (RF-NUC-161). El núcleo lleva
 * las revisiones, el registro de cambios, los cursores y las retiradas; el módulo solo sabe
 * cargar SUS entidades, aplicando la visibilidad. `ctx.db` es la transacción de solo lectura
 * en la que se sirve la página: no se usa otro cliente.
 */
export interface SyncProvider {
  /** = id del módulo. */
  scope: string;
  /** Permiso de lectura que exige el ámbito, además de `core.household.read`. */
  permission: string;
  /**
   * Tipos de entidad que se replican y la tabla de la que sale cada uno. Toda escritura de una
   * de estas tablas llama a `recordChange` en su transacción (lo comprueban las pruebas).
   */
  entities: Readonly<Record<string, WritableTable>>;
  /**
   * Carga entidades por identificador. Una que no existe o que el miembro NO VE no se devuelve,
   * y el núcleo se la entrega como retirada.
   */
  load(ctx: HouseholdContext, entityType: string, ids: readonly string[]): Promise<SyncEntity[]>;
  /**
   * Una página de TODO lo que ve el miembro, en un orden estable por clave (no por fecha ni por
   * posición), para que lo que cambie entre dos páginas no haga saltarse ni repetir nada.
   * `cursor` es el `nextCursor` de la página anterior; `null` al acabar.
   */
  snapshot(ctx: HouseholdContext, page: { cursor: string | null; limit: number }): Promise<{ entities: SyncEntity[]; nextCursor: string | null }>;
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
    /** Si alguna entidad del módulo admite gastos imputados (RF-NUC-174). */
    costTargets?: () => Promise<CostTargetProvider>;
    /** Si el módulo registra costes y guarda su importe. Lo iguala el núcleo; exige consumir `core.cost.updated` con `followCostUpdated`. */
    costCopies?: () => Promise<CostCopies>;
    /** Herramientas MCP del módulo (RF-NUC-144). */
    mcp?: () => Promise<readonly McpTool[]>;
    /** Recursos MCP del módulo (RF-NUC-146). */
    mcpResources?: () => Promise<readonly McpResource[]>;
    /** *Prompts* MCP del módulo (RF-NUC-146). */
    mcpPrompts?: () => Promise<readonly McpPrompt[]>;
    export?: () => Promise<HouseholdExporter>;
    /** Solo módulos con entidades que no ve todo el hogar. */
    visibility?: () => Promise<VisibilityProvider>;
    /** Si el módulo enlaza contactos de la agenda (RF-NUC-166). */
    contactUsage?: () => Promise<ContactUsageProvider>;
    /** Solo módulos con offline.level = "replica". */
    sync?: () => Promise<SyncProvider>;
    /** Solo `lists`: destino de las propuestas a listas (apartado 6.15). */
    listTarget?: () => Promise<ListTargetProvider>;
  };
  seed?: () => Promise<SeedFn>;
  lifecycle?: ModuleLifecycle;
}

/**
 * Lo que un módulo ejecuta al activarse o desactivarse en un hogar, en la transacción que lo
 * activa (`ctx.db` ya es esa transacción). `onEnable` corre también al CREAR un hogar que nace con
 * el módulo activo (RF-NUC-57). Debe ser idempotente, y no llamar a nada externo.
 */
export interface ModuleLifecycle {
  onEnable?: () => Promise<(ctx: HouseholdContext) => Promise<void>>;
  onDisable?: () => Promise<(ctx: HouseholdContext) => Promise<void>>;
}
