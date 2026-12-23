import {
  CORE_EVENT_DEFS,
  defaultSummaryKey,
  type CoreEventName,
  type CoreEventPayload,
  type EntityRef,
  type EventDef,
  type ModuleId,
} from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { recordActivity, type ActivityChanges, type SummaryParam } from "./activity-record";
import { jsonb, tenantDb, type TenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { logger, type Actor, type EventDelivery, type EventHandler, type HouseholdContext, type JobDef } from "@/core/kernel";

// Bus de eventos del servidor (02-arquitectura-modular.md, apartado 6.11).
//
// Garantías:
//  - ATÓMICO CON LA ESCRITURA. `emit` escribe en la transacción de quien emite: la entrada de
//    actividad (si el evento lleva `audit: true`) y una fila de `core_event_outbox` por
//    suscriptor. Si la transacción se deshace, no hay actividad ni entrega; si se confirma,
//    las dos cosas existen. La actividad se escribe UNA vez, al emitir: reintentar una
//    entrega nunca la duplica.
//  - AL MENOS UNA VEZ, SIN ORDEN. Tras confirmar, cada fila pendiente se convierte en un
//    trabajo de la cola (`event.<evento>.<módulo>`, con sus reintentos) y se borra. Entre
//    encolar y borrar puede caerse el proceso: la entrega se repite. Los manejadores deben
//    ser idempotentes (`EventDelivery.id` es el mismo en cada repetición).
//  - UN SUSCRIPTOR QUE FALLA NO ROMPE NADA: se ejecuta después de la escritura, en su propio
//    trabajo; su fallo no afecta a quien emitió ni a los demás suscriptores.
//  - SI LA COLA NO ESTÁ EN MARCHA, las filas esperan en `core_event_outbox` y se entregan
//    cuando vuelve (trabajo `core.events.dispatch`, cada minuto).
//  - SI EL MÓDULO ESTÁ RETIRADO DE LA INSTANCIA (`FOGARR_DISABLED_MODULES`), sus filas esperan
//    igual y se entregan cuando vuelve: ningún hogar se entera de que vuelve, así que no hay
//    `lifecycle.onEnable` que ponga al día lo perdido. Donde es el HOGAR quien lo tiene
//    desactivado, la entrega se descarta: al módulo le toca ponerse al día (su `onEnable` o su
//    trabajo diario).
//  - Lo que NO falla en silencio: un evento no declarado o un payload que no cumple su
//    esquema lanzan, y la escritura que lo emitía se deshace.

export class EventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EventError";
  }
}

export interface EventSubscriber {
  /** Módulo que consume el evento. */
  consumer: ModuleId;
  event: string;
  mode: "job" | "inline";
  handler: () => Promise<EventHandler>;
}

export interface EventsConfig {
  /** Eventos de los módulos (los del núcleo se añaden solos). */
  events?: readonly EventDef[];
  subscribers?: readonly EventSubscriber[];
  /** Encola un trabajo. `null` si la cola no está en marcha. */
  enqueue?: (job: string, payload: Record<string, unknown>) => Promise<string | null>;
  /** Módulos retirados de la instancia: sus entregas esperan a que vuelvan. */
  disabledModules?: readonly ModuleId[];
  /**
   * Esperas de los pases de entrega que siguen a un `emit` con suscriptores. Hay varios
   * porque `emit` ocurre ANTES de que la transacción se confirme. `[]`: sin pases
   * automáticos (pruebas, CLI): solo `dispatchPendingEvents()` y el trabajo de cada minuto.
   */
  kickDelaysMs?: readonly number[];
}

interface ResolvedConfig {
  definitions: ReadonlyMap<string, EventDef>;
  subscribers: ReadonlyMap<string, readonly EventSubscriber[]>;
  enqueue: (job: string, payload: Record<string, unknown>) => Promise<string | null>;
  disabledModules: readonly ModuleId[];
  kickDelaysMs: readonly number[];
}

const DEFAULT_KICK_DELAYS_MS = [25, 250, 2_000, 10_000] as const;

function resolve(config: EventsConfig): ResolvedConfig {
  const definitions = new Map<string, EventDef>();
  for (const def of [...CORE_EVENT_DEFS, ...(config.events ?? [])]) definitions.set(def.name, def);
  const subscribers = new Map<string, EventSubscriber[]>();
  for (const subscriber of config.subscribers ?? []) {
    if (!definitions.has(subscriber.event)) throw new EventError(`${subscriber.consumer}: consume un evento que nadie emite: ${subscriber.event}`);
    subscribers.set(subscriber.event, [...(subscribers.get(subscriber.event) ?? []), subscriber]);
  }
  return {
    definitions,
    subscribers,
    enqueue: config.enqueue ?? (async () => null),
    disabledModules: config.disabledModules ?? [],
    kickDelaysMs: config.kickDelaysMs ?? DEFAULT_KICK_DELAYS_MS,
  };
}

// Sin configurar valen los eventos del núcleo, sin suscriptores: `emit` valida y audita.
let current: ResolvedConfig = resolve({});

/** La llama `src/bootstrap.ts` una vez, con los eventos y las suscripciones del registro. */
export function configureEvents(config: EventsConfig): void {
  stopEventDispatch();
  current = resolve(config);
}

/** Cola de un suscriptor: `event.<evento>.<módulo>` (02-arquitectura-modular.md, apartado 6.11). */
export function eventJobName(event: string, consumer: string): string {
  return `event.${event}.${consumer}`;
}

/** Quién emite, cuando no hay `HouseholdContext` (el asistente, crear un hogar, canjear una invitación). */
export interface EventSource {
  householdId: string;
  /** Cliente acotado al hogar, DENTRO de la transacción de la escritura. */
  db: TenantDb;
  actor: { kind: Actor["kind"]; memberId: string | null };
  now: Date;
}

export interface EmitOptions {
  /** Entidad a la que se refiere la entrada de actividad. */
  ref?: EntityRef;
  /** Clave i18n del resumen. Por defecto, `<propietario>.activity.<entidad>.<verbo>`. */
  summaryKey?: string;
  summaryParams?: Record<string, SummaryParam>;
  /** `{ campo: { from, to } }`. Nunca secretos. */
  changes?: ActivityChanges;
  /**
   * `false`: esta emisión NO deja entrada de actividad aunque el evento se declare con
   * `audit: true`; los suscriptores la reciben igual. Para entidades que no ve todo el hogar
   * (una lista privada, docs/spec/03-listas.md, apartado 9.1). Lo anotado ANTES de que dejara de
   * verla todo el hogar lo oculta `@/core/activity` al leer. Sin indicarlo, manda el descriptor.
   */
  audit?: boolean;
}

/**
 * Emite desde un origen explícito. Para quien escribe sin contexto de hogar: los servicios
 * del núcleo (asistente, canje) y los trabajos de hogar de los módulos, cuyo origen es el
 * `HouseholdJobScope` de `forEachHousehold` (actor `system`, sin miembro). El resto usa
 * `emit(ctx, …)`.
 */
export async function emitFrom<N extends CoreEventName>(source: EventSource, name: N, payload: CoreEventPayload<N>, options?: EmitOptions): Promise<void>;
export async function emitFrom(source: EventSource, name: string, payload: unknown, options?: EmitOptions): Promise<void>;
export async function emitFrom(source: EventSource, name: string, payload: unknown, options: EmitOptions = {}): Promise<void> {
  const config = current;
  const def = config.definitions.get(name);
  if (!def) throw new EventError(`Evento no declarado en ningún descriptor: ${name}`);
  const parsed = def.schema.safeParse(payload);
  if (!parsed.success) {
    // Solo los campos que fallan: los valores del payload no llegan al mensaje ni al registro.
    const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "(raíz)").join(", ");
    throw new EventError(`Payload no válido para ${name}: ${fields}`);
  }
  const subscribers = config.subscribers.get(name) ?? [];
  const audit = def.audit && options.audit !== false;
  if (!audit && subscribers.length === 0) return;

  // Si ya hay transacción (lo normal), se une a ella; si no, actividad y entregas van juntas.
  await source.db.transaction(async (trx) => {
    if (audit) {
      await recordActivity(trx, {
        event: name,
        actor: source.actor,
        ref: options.ref,
        summaryKey: options.summaryKey ?? defaultSummaryKey(name),
        summaryParams: options.summaryParams,
        changes: options.changes,
        now: source.now,
      });
    }
    if (subscribers.length > 0) {
      await trx
        .insertInto("core_event_outbox")
        .values(
          subscribers.map((subscriber) => ({
            id: createId(),
            event: name,
            consumer: subscriber.consumer,
            payload: jsonb(parsed.data),
            actorMemberId: source.actor.memberId,
            actorKind: source.actor.kind,
            occurredAt: source.now,
            createdAt: source.now,
          })),
        )
        .execute();
    }
  });
  if (subscribers.length > 0) kick();
}

/**
 * Emite un evento (02-arquitectura-modular.md, apartado 6.11). Se llama DENTRO de la
 * transacción de la escritura, pasando su cliente en `tx`:
 *
 *   await ctx.db.transaction(async (tx) => {
 *     await tx.insertInto("vehicles_vehicle").values(…).execute();
 *     await emit(ctx, "vehicles.vehicle.created", { vehicleId }, { tx, ref });
 *   });
 *
 * Sin `tx` usa `ctx.db`: vale para una escritura de una sola sentencia que ya se ha
 * confirmado, pero entonces el evento no es atómico con ella.
 */
export async function emit<N extends CoreEventName>(ctx: HouseholdContext, name: N, payload: CoreEventPayload<N>, options?: EmitOptions & { tx?: TenantDb }): Promise<void>;
export async function emit(ctx: HouseholdContext, name: string, payload: unknown, options?: EmitOptions & { tx?: TenantDb }): Promise<void>;
export async function emit(ctx: HouseholdContext, name: string, payload: unknown, options: EmitOptions & { tx?: TenantDb } = {}): Promise<void> {
  const { tx, ...details } = options;
  await emitFrom(
    { householdId: ctx.householdId, db: tx ?? ctx.db, actor: { kind: ctx.actor.kind, memberId: ctx.member.id }, now: ctx.now },
    name,
    payload,
    details,
  );
}

// ---------------------------------------------------------------------------------------
// Entrega

interface DeliveryData {
  deliveryId: string;
  householdId: string;
  event: string;
  payload: unknown;
  actorKind: string;
  actorMemberId: string | null;
  occurredAt: string;
}

const ACTOR_KINDS: readonly Actor["kind"][] = ["user", "guest", "api", "system"];

function deliveryDataOf(value: unknown): DeliveryData {
  const data = value as Partial<DeliveryData> | null;
  if (!data || typeof data.deliveryId !== "string" || typeof data.householdId !== "string" || typeof data.event !== "string" || typeof data.occurredAt !== "string") {
    throw new EventError("Datos de entrega de evento no válidos");
  }
  return { ...data, actorKind: data.actorKind ?? "system", actorMemberId: data.actorMemberId ?? null } as DeliveryData;
}

/**
 * Ejecuta un suscriptor. Se salta la entrega si el módulo consumidor no está activo en ese hogar
 * (RF-NUC-58) o si el hogar ya no existe. Si está retirado de la instancia, la devuelve a
 * `core_event_outbox`: es un trabajo que ya estaba en la cola cuando se retiró.
 */
async function runSubscriber(subscriber: EventSubscriber, data: DeliveryData, now: Date): Promise<void> {
  const db = tenantDb(getRootDb(), data.householdId);
  // `FOR SHARE`: si el módulo se está activando ahora, espera a que termine. Su preparación
  // (`lifecycle.onEnable`) puede haber mirado ya los datos sin ver esta escritura, y saltarse la
  // entrega la perdería.
  const row = await db.selectFrom("core_household_module").select("enabled").where("moduleId", "=", subscriber.consumer).forShare().executeTakeFirst();
  if (!row?.enabled) return;
  const actorKind = ACTOR_KINDS.find((kind) => kind === data.actorKind) ?? "system";
  // También espera la de un hogar cerrado para borrarse (RF-NUC-28): si se recupera, se entrega.
  const closed = await db.selectFrom("core_household").select("id").where("removalDueAt", "is not", null).executeTakeFirst();
  if (closed || current.disabledModules.includes(subscriber.consumer)) {
    await db
      .insertInto("core_event_outbox")
      .values({ id: data.deliveryId, event: data.event, consumer: subscriber.consumer, payload: jsonb(data.payload), actorMemberId: data.actorMemberId, actorKind, occurredAt: new Date(data.occurredAt), createdAt: now })
      .onConflict((conflict) => conflict.column("id").doNothing())
      .execute();
    return;
  }
  const handler = await subscriber.handler();
  const delivery: EventDelivery = {
    id: data.deliveryId,
    event: data.event,
    householdId: data.householdId,
    payload: data.payload,
    actor: { kind: actorKind, memberId: data.actorMemberId },
    occurredAt: new Date(data.occurredAt),
    db,
    now,
  };
  await handler(delivery);
}

function findSubscriber(event: string, consumer: string): EventSubscriber | undefined {
  return current.subscribers.get(event)?.find((subscriber) => subscriber.consumer === consumer);
}

export interface DispatchResult {
  /** Filas retiradas de `core_event_outbox` (encoladas, ejecutadas en línea o sin suscriptor). */
  dispatched: number;
  /** La cola no estaba en marcha: quedan entregas esperando. */
  queueDown: boolean;
  /** Se llenó el lote: puede haber más. */
  more: boolean;
}

const BATCH = 100;

/**
 * Un pase de entrega: toma un lote de filas confirmadas de `core_event_outbox` (las de
 * transacciones abiertas o deshechas no se ven), encola el trabajo de cada una y las borra.
 * Varios procesos pueden pasar a la vez: cada uno se salta las filas que otro tiene
 * bloqueadas. Las de un módulo retirado de la instancia o de un hogar a la espera de borrarse ni se
 * miran: se quedan esperando. Lee
 * todos los hogares: usa el Kysely sin acotar.
 */
export async function dispatchPendingEvents(now: Date = new Date()): Promise<DispatchResult> {
  const config = current;
  return getRootDb()
    .transaction()
    .execute(async (trx) => {
      const rows = await trx
        .selectFrom("core_event_outbox")
        .selectAll()
        .where("householdId", "not in", (eb) => eb.selectFrom("core_household").select("id").where("removalDueAt", "is not", null))
        .$if(config.disabledModules.length > 0, (query) => query.where("consumer", "not in", [...config.disabledModules]))
        .orderBy("createdAt", "asc")
        .orderBy("id", "asc")
        .limit(BATCH)
        .forUpdate()
        .skipLocked()
        .execute();
      const done: string[] = [];
      let queueDown = false;
      for (const row of rows) {
        const subscriber = findSubscriber(row.event, row.consumer);
        const data: DeliveryData = {
          deliveryId: row.id,
          householdId: row.householdId,
          event: row.event,
          payload: row.payload,
          actorKind: row.actorKind,
          actorMemberId: row.actorMemberId,
          occurredAt: row.occurredAt.toISOString(),
        };
        if (!subscriber) {
          // La suscripción ya no existe en esta versión: no hay a quién entregar.
          logger.warn({ event: row.event, consumer: row.consumer, deliveryId: row.id }, "evento sin suscriptor: entrega descartada");
        } else if (subscriber.mode === "inline") {
          try {
            await runSubscriber(subscriber, data, now);
          } catch (error) {
            logger.error(
              { event: row.event, consumer: row.consumer, deliveryId: row.id, err: error },
              "suscriptor en línea fallido: no se reintenta",
            );
          }
        } else {
          const jobId = await config.enqueue(eventJobName(row.event, row.consumer), { ...data });
          if (jobId === null) {
            queueDown = true;
            break;
          }
        }
        done.push(row.id);
      }
      if (done.length > 0) await trx.deleteFrom("core_event_outbox").where("id", "in", done).execute();
      return { dispatched: done.length, queueDown, more: !queueDown && rows.length === BATCH };
    });
}

/** Pases hasta vaciar lo pendiente (o hasta ver que la cola no está en marcha). */
export async function drainPendingEvents(now: Date = new Date()): Promise<number> {
  let total = 0;
  for (;;) {
    const result = await dispatchPendingEvents(now);
    total += result.dispatched;
    if (!result.more) return total;
  }
}

let timer: NodeJS.Timeout | undefined;
let generation = 0;

function schedule(mine: number, step: number): void {
  const delay = current.kickDelaysMs[step];
  if (delay === undefined) return;
  timer = setTimeout(() => {
    void drainPendingEvents()
      .catch((error: unknown) => {
        logger.error({ err: error }, "no se han podido entregar los eventos pendientes: se reintentará");
      })
      .then(() => {
        if (mine === generation) schedule(mine, step + 1);
      });
  }, delay);
  timer.unref();
}

/** Programa los pases de entrega que siguen a un `emit`. */
function kick(): void {
  generation += 1;
  clearTimeout(timer);
  schedule(generation, 0);
}

/** Cancela los pases programados (parada del proceso). Lo pendiente queda en la tabla. */
export function stopEventDispatch(): void {
  generation += 1;
  clearTimeout(timer);
  timer = undefined;
}

// ---------------------------------------------------------------------------------------
// Trabajos

/**
 * Un trabajo por suscripción en modo `job`: `event.<evento>.<módulo>`. Reintentos de la cola
 * (3, con espera creciente desde 30 s); agotados, queda como `failed` en la cola.
 */
export function eventJobs(subscribers: readonly EventSubscriber[]): JobDef[] {
  return subscribers
    .filter((subscriber) => subscriber.mode === "job")
    .map((subscriber) => ({
      name: eventJobName(subscriber.event, subscriber.consumer),
      handler: async () => async (payload: unknown, run: { now: Date }) => runSubscriber(subscriber, deliveryDataOf(payload), run.now),
    }));
}

/**
 * Trabajo `core.events.dispatch`: cada minuto entrega lo que haya quedado en
 * `core_event_outbox` (la cola estaba parada, el proceso se cayó tras confirmar, otro
 * proceso emitió sin cola). Lo normal es que no encuentre nada.
 */
export const eventsDispatchJob: JobDef = {
  name: "core.events.dispatch",
  cron: "* * * * *",
  handler: async () => async (_payload, run) => {
    const dispatched = await drainPendingEvents(run.now);
    if (dispatched > 0) logger.info({ job: "core.events.dispatch", dispatched }, "eventos pendientes entregados");
  },
};
