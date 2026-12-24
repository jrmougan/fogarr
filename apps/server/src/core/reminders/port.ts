import { MANUAL_REMINDER_KIND, NotFoundError, PolicyError, ValidationError, type EntityRef, type ReminderMissedPolicy, type ReminderRecurrence } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { readableDocumentsAmong } from "@/core/document-access";
import { isSeenBy } from "@/core/entity-visibility";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ReminderError, remindersConfig } from "./config";
import { loadRotation } from "./rotation-store";
import {
  applyFields,
  assertFields,
  baseQuery,
  defaultLeadTimes,
  dueOf,
  householdTimezone,
  insertReminder,
  isClosedInSeries,
  lockReminder,
  lockSeries,
  markUnconfirmed,
  reopenRecord,
  resolveDue,
  sameDue,
  withAssignees,
  type ReminderFields,
  type ReminderRecord,
  type ReminderSource,
  type ReminderTitle,
} from "./store";

// Puerto para los módulos (02-arquitectura-modular.md, apartado 6.4; RF-NUC-80, RF-NUC-87).
// Un módulo DECLARA qué recordatorios tiene una entidad y el núcleo los mantiene: `upsert`
// uno a uno o `syncFor` el conjunto completo. `dedupeKey` los identifica en el hogar
// («pets:carePlan:<id>»). Con contexto de hogar (`upsert`…) o desde un trabajo o un
// suscriptor de eventos (`upsertFrom`…), que no lo tienen.
//
// Quien llama ya ha comprobado SU permiso sobre la entidad y que la entidad es del hogar.

export type ReminderInput = {
  ref: EntityRef;
  /** `<moduleId>.<clave>`, p. ej. "vehicles.itv". */
  kind: string;
  /** Única en el hogar. La misma clave es el mismo recordatorio. */
  dedupeKey: string;
  notes?: string | undefined;
  /** Exactamente uno de los dos. */
  dueDate?: PlainDate | undefined;
  dueAt?: Date | undefined;
  recurrence?: ReminderRecurrence | undefined;
  /** Minutos. Por defecto, 7 días y 1 día. */
  leadTimes?: readonly number[] | undefined;
  /** Vacío o sin él: todos los miembros con acceso al módulo. */
  assigneeMemberIds?: readonly string[] | undefined;
  /**
   * Turno (`@/core/rotations`, RF-NUC-168) de ESTE módulo: el único asignado es a quien le toca.
   * Incompatible con `assigneeMemberIds`.
   */
  rotationId?: string | undefined;
  /** Si nadie lo marca (RF-NUC-169 c): `KEEP` (por defecto), `SKIP` o `CONFIRM`. */
  missedPolicy?: ReminderMissedPolicy | undefined;
  /** Por defecto, `true`; las rutinas de un módulo lo ponen a `false` (RF-NUC-169 d). */
  showInCalendar?: boolean | undefined;
  /** Solo con `dueAt`: aviso si sigue sin marcar pasado ese margen; obligatorio con `CONFIRM`. */
  overdueNotifyMinutes?: number | undefined;
  /**
   * Solo al crearlo o moverlo de fecha: cuentan los avisos posteriores a ese instante, aunque ya
   * hayan pasado (por defecto, ahora). El módulo que crea él mismo la ocurrencia siguiente conserva así su aviso.
   */
  noticeSince?: Date | undefined;
  /**
   * Lo que se dio por hecho se ha deshecho en el módulo (una tarea desmarcada): si el de esa clave está
   * cerrado, vuelve a haber uno pendiente también con la misma fecha. El cerrado queda en el historial.
   */
  isUndone?: boolean | undefined;
  /** Un módulo usa siempre `titleKey`: cada destinatario lo lee en su idioma. */
} & ReminderTitle;

export interface PortOptions {
  /** Cliente de la transacción de quien escribe la entidad: si se deshace, el recordatorio también. */
  tx?: TenantDb | undefined;
}

const MAX_KEY = 160;
const MAX_TEXT = 200;

/** La entidad de un módulo admite recordatorios y turnos (`remindable` en su descriptor). */
export function assertRemindable(ref: EntityRef): void {
  const { descriptors } = remindersConfig();
  if (ref.moduleId === "core") throw new ReminderError("Solo las entidades de un módulo tienen recordatorios declarados");
  if (descriptors) {
    const entity = descriptors.find((descriptor) => descriptor.id === ref.moduleId)?.entities.find((candidate) => candidate.type === ref.entityType);
    if (!entity?.remindable) throw new ReminderError(`La entidad ${ref.moduleId}.${ref.entityType} no admite recordatorios (remindable)`);
  }
}

function assertDeclaration(input: ReminderInput): void {
  const { hasMessage } = remindersConfig();
  const { ref, kind, dedupeKey } = input;
  assertRemindable(ref);
  if (ref.moduleId === "core" || kind === MANUAL_REMINDER_KIND || !kind.startsWith(`${ref.moduleId}.`)) throw new ReminderError(`kind no válido para ${ref.moduleId}: ${kind}`);
  if (dedupeKey.length === 0 || dedupeKey.length > MAX_KEY) throw new ReminderError("dedupeKey no válida");
  if ((input.title === undefined) === (input.titleKey === undefined)) throw new ReminderError("Indica exactamente uno de title y titleKey");
  if (input.titleKey !== undefined && hasMessage && !hasMessage(input.titleKey)) throw new ReminderError(`Clave i18n de recordatorio sin texto en «es»: ${input.titleKey}`);
  if (Object.values(input.titleParams ?? {}).some((value) => typeof value === "number" && !Number.isFinite(value))) throw new ReminderError("titleParams: número no válido");
  const texts = [input.title, ...Object.values(input.titleParams ?? {})].filter((value) => typeof value === "string");
  if (input.title === "" || texts.some((text) => text.length > MAX_TEXT)) throw new ReminderError("Título de recordatorio vacío o demasiado largo");
}

const headingOf = (input: ReminderInput): ReminderTitle =>
  input.titleKey === undefined ? { title: input.title } : { titleKey: input.titleKey, titleParams: input.titleParams };

/** Como `upsert`, sin contexto de hogar: para trabajos (`HouseholdJobScope`) y suscriptores de eventos. */
export async function upsertFrom(source: ReminderSource, input: ReminderInput): Promise<ReminderRecord> {
  assertDeclaration(input);
  return source.db.transaction(async (tx) => {
    const { now } = source;
    await lockSeries(tx);
    const timeZone = await householdTimezone(tx);
    const fields: ReminderFields = {
      heading: headingOf(input),
      notes: input.notes ?? null,
      due: resolveDue(input),
      recurrence: input.recurrence ?? null,
      leadTimes: input.leadTimes ?? defaultLeadTimes(),
      assigneeMemberIds: input.assigneeMemberIds ?? [],
      rotationId: input.rotationId ?? null,
      missedPolicy: input.missedPolicy,
      showInCalendar: input.showInCalendar,
      overdueNotifyMinutes: input.overdueNotifyMinutes ?? null,
    };
    if (input.rotationId !== undefined) {
      // El turno, de este hogar (el cliente acotado no ve otro) y del mismo módulo.
      const rotation = await loadRotation(tx, input.rotationId);
      if (!rotation || rotation.ref?.moduleId !== input.ref.moduleId) throw new ReminderError(`Turno no encontrado en ${input.ref.moduleId}: ${input.rotationId}`);
    }
    await assertFields(tx, fields, timeZone);
    const current = await lockReminder(tx, { dedupeKey: input.dedupeKey });
    if (current && current.ref?.moduleId !== input.ref.moduleId) throw new ReminderError(`dedupeKey de otro módulo: ${input.dedupeKey}`);
    if (current && (current.status === "PENDING" || current.status === "CANCELLED")) {
      // Volver a declarar una serie con la fecha de una ocurrencia ya cerrada no la hace
      // retroceder: la que está pendiente es posterior.
      if (current.seriesId && !sameDue(dueOf(current), fields.due) && (await isClosedInSeries(tx, current.seriesId, fields.due))) fields.due = dueOf(current);
      return applyFields(tx, current, fields, { timeZone, now, noticedSince: input.noticeSince, kind: input.kind, ref: input.ref });
    }
    if (current) {
      // Ya hecho u omitido. Con la misma fecha no hay nada que declarar: volver a hacerlo (un
      // trabajo de reconciliación) no lo resucita. Con otra es el siguiente ciclo: se queda
      // con la clave y el cerrado pasa al historial.
      if (!input.isUndone && sameDue(dueOf(current), fields.due)) return current;
      await tx.updateTable("core_reminder").set({ dedupeKey: null, updatedAt: now }).where("id", "=", current.id).execute();
    }
    return insertReminder(
      tx,
      fields,
      { kind: input.kind, ref: input.ref, dedupeKey: input.dedupeKey, createdByMemberId: source.actor?.memberId ?? null },
      { timeZone, now, noticedSince: input.noticeSince },
    );
  });
}

/** Cancela todo lo abierto de una entidad: también las tomas sin confirmar (RF-NUC-169 n). */
const cancelOpen = (tx: TenantDb, ref: EntityRef, now: Date) =>
  tx
    .updateTable("core_reminder")
    .set({ status: "CANCELLED", completedAt: now, snoozedUntil: null, updatedAt: now })
    .where("status", "in", ["PENDING", "UNCONFIRMED"])
    .where("refModule", "=", ref.moduleId)
    .where("refType", "=", ref.entityType)
    .where("refId", "=", ref.entityId);

/**
 * Retira pendientes que el módulo ya no declara (`syncFor`, `cancelByKey`). Se cancelan, salvo una
 * toma (`CONFIRM`) cuya hora ya pasó: esa queda sin confirmar, sin siguiente y sin aviso
 * (RF-NUC-169 n). Con `lockSeries` y las filas bloqueadas.
 */
async function retire(source: ReminderSource, records: readonly ReminderRecord[]): Promise<void> {
  if (records.length === 0) return;
  const { db: tx, now } = source;
  const timeZone = await householdTimezone(tx);
  for (const record of records) {
    if (record.status !== "PENDING") continue;
    if (record.missedPolicy === "CONFIRM" && record.dueAt !== null && record.dueAt.getTime() <= now.getTime()) {
      await markUnconfirmed(source, record, timeZone, { occurrence: null });
    } else {
      await tx.updateTable("core_reminder").set({ status: "CANCELLED", completedAt: now, snoozedUntil: null, updatedAt: now }).where("id", "=", record.id).execute();
    }
  }
}

/** Como `cancelFor`, sin contexto de hogar. */
export async function cancelForFrom(source: ReminderSource, ref: EntityRef, kind?: string): Promise<void> {
  await source.db.transaction(async (tx) => {
    await lockSeries(tx);
    let query = cancelOpen(tx, ref, source.now);
    if (kind !== undefined) query = query.where("kind", "=", kind);
    await query.execute();
  });
}

/** Como `cancelForFrom`, para muchas entidades de un tipo de una vez (vaciar o borrar una lista). */
export async function cancelForAllFrom(source: ReminderSource, type: Pick<EntityRef, "moduleId" | "entityType">, entityIds: readonly string[]): Promise<void> {
  if (entityIds.length === 0) return;
  await source.db.transaction(async (tx) => {
    const open = () => baseQuery(tx).where("status", "in", ["PENDING", "UNCONFIRMED"]).where("refModule", "=", type.moduleId).where("refType", "=", type.entityType).where("refId", "in", [...entityIds]);
    // Sin ninguno no se toma el turno de los recordatorios del hogar.
    if (!(await open().limit(1).executeTakeFirst())) return;
    await lockSeries(tx);
    const rows = await open().orderBy("id").forUpdate().execute();
    if (rows.length === 0) return;
    await tx
      .updateTable("core_reminder")
      .set({ status: "CANCELLED", completedAt: source.now, snoozedUntil: null, updatedAt: source.now })
      .where("id", "in", rows.map((row) => row.id))
      .execute();
  });
}

/**
 * Olvida el historial de recordatorios de unas entidades: va a verlas alguien que antes no las veía, y lo
 * cerrado conserva el título, las fechas y las personas de entonces. Queda, con el título de ahora, el que
 * cierra la ocurrencia ACTUAL (misma fecha y con su clave): sin él, volver a declararla la resucitaría.
 */
export async function forgetClosedFrom(source: ReminderSource, type: Pick<EntityRef, "moduleId" | "entityType">, entities: readonly { entityId: string; title: string; dueDate: PlainDate | null }[]): Promise<void> {
  if (entities.length === 0) return;
  await source.db.transaction(async (tx) => {
    const closed = () =>
      baseQuery(tx).where("status", "not in", ["PENDING", "UNCONFIRMED"]).where("refModule", "=", type.moduleId).where("refType", "=", type.entityType).where("refId", "in", entities.map((entity) => entity.entityId));
    if (!(await closed().limit(1).executeTakeFirst())) return;
    await lockSeries(tx);
    const byId = new Map(entities.map((entity) => [entity.entityId, entity]));
    const forgotten: string[] = [];
    for (const row of await closed().orderBy("id").forUpdate().execute()) {
      const entity = byId.get(row.refId ?? "");
      if (entity && row.dedupeKey !== null && row.status !== "CANCELLED" && row.dueDate !== null && row.dueDate === entity.dueDate) {
        if (row.title !== entity.title) await tx.updateTable("core_reminder").set({ title: entity.title, updatedAt: source.now }).where("id", "=", row.id).execute();
      } else forgotten.push(row.id);
    }
    if (forgotten.length > 0) await tx.deleteFrom("core_reminder").where("id", "in", forgotten).execute();
  });
}

/** Como `syncFor`, sin contexto de hogar. */
export async function syncFrom(source: ReminderSource, ref: EntityRef, inputs: readonly Omit2<ReminderInput, "ref">[]): Promise<ReminderRecord[]> {
  return source.db.transaction(async (tx) => {
    const inside = { ...source, db: tx };
    const keys = inputs.map((input) => input.dedupeKey);
    if (new Set(keys).size !== keys.length) throw new ReminderError("syncFor: dedupeKey repetida");
    await lockSeries(tx);
    const records: ReminderRecord[] = [];
    for (const input of inputs) records.push(await upsertFrom(inside, { ...input, ref } as ReminderInput));
    let stale = baseQuery(tx)
      .where("status", "=", "PENDING")
      .where("refModule", "=", ref.moduleId)
      .where("refType", "=", ref.entityType)
      .where("refId", "=", ref.entityId)
      .where("dedupeKey", "is not", null);
    if (keys.length > 0) stale = stale.where("dedupeKey", "not in", keys);
    await retire(inside, await withAssignees(tx, await stale.orderBy("id").forUpdate().execute()));
    return records;
  });
}

/** Como `cancelByKey`, sin contexto de hogar. */
export async function cancelByKeyFrom(source: ReminderSource, dedupeKey: string, options: { check?: (record: ReminderRecord) => void } = {}): Promise<void> {
  await source.db.transaction(async (tx) => {
    await lockSeries(tx);
    const current = await lockReminder(tx, { dedupeKey });
    if (!current || current.ref === null || current.ref.moduleId === "core") return;
    options.check?.(current);
    await retire({ ...source, db: tx }, [current]);
  });
}

/** Como `reopen`, sin contexto de hogar. Una toma cuya hora no ha llegado queda retirada: quien llama la vuelve a declarar. */
export async function reopenFrom(source: ReminderSource, reminderId: string, options: { check?: (record: ReminderRecord) => void } = {}): Promise<ReminderRecord> {
  return source.db.transaction(async (tx) => {
    await lockSeries(tx);
    const current = await lockReminder(tx, { id: reminderId });
    if (!current || current.status === "CANCELLED") throw new NotFoundError("Recordatorio no encontrado");
    if (current.ref === null || current.ref.moduleId === "core") throw new ReminderError("reopen: solo los recordatorios de un módulo");
    options.check?.(current);
    // Deshacer dos veces es lo mismo que una.
    if (current.status === "UNCONFIRMED") return current;
    if (current.missedPolicy !== "CONFIRM" || (current.status !== "DONE" && current.status !== "SKIPPED")) {
      throw new PolicyError("REMINDER_NOT_CLOSED", "Solo se reabre una toma hecha u omitida");
    }
    return reopenRecord(tx, current, source.now);
  });
}

/** `Omit` que conserva las alternativas de una unión (título o clave). */
type Omit2<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function sourceOf(ctx: HouseholdContext, options: PortOptions): ReminderSource {
  return { householdId: ctx.householdId, db: options.tx ?? ctx.db, actor: { kind: ctx.actor.kind, memberId: ctx.member.id }, now: ctx.now };
}

/** Lo de un módulo que el miembro no ve, no existe (404). */
export function requireModuleAccess(ctx: HouseholdContext, ref: EntityRef): void {
  if (ref.moduleId !== "core" && !ctx.canAccessModule(ref.moduleId)) throw new NotFoundError("Entidad no encontrada");
}

/**
 * Declara un recordatorio de una entidad; con la misma `dedupeKey`, actualiza el que hay
 * (RF-NUC-80). Se llama DENTRO de la transacción de la escritura, con su cliente en `tx`.
 * Mover la fecha mueve el recordatorio y no repite avisos ya enviados para una fecha idéntica
 * (RF-NUC-87). Uno cancelado vuelve a estar pendiente; uno ya hecho, solo con otra fecha.
 */
export async function upsert(ctx: HouseholdContext, input: ReminderInput, options: PortOptions = {}): Promise<ReminderRecord> {
  requirePermission(ctx, "core.reminder.create");
  requireModuleAccess(ctx, input.ref);
  return upsertFrom(sourceOf(ctx, options), input);
}

/** Cancela los pendientes de una entidad (todos o los de un `kind`): al borrarla o archivarla. */
export async function cancelFor(ctx: HouseholdContext, ref: EntityRef, kind?: string, options: PortOptions = {}): Promise<void> {
  requirePermission(ctx, "core.reminder.create");
  requireModuleAccess(ctx, ref);
  await cancelForFrom(sourceOf(ctx, options), ref, kind);
}

/**
 * Declara el conjunto COMPLETO de recordatorios de una entidad: crea o actualiza los de
 * `inputs` y cancela los demás pendientes que tenía. Para no llevar la cuenta de qué sobra.
 */
export async function syncFor(ctx: HouseholdContext, ref: EntityRef, inputs: readonly Omit2<ReminderInput, "ref">[], options: PortOptions = {}): Promise<ReminderRecord[]> {
  requirePermission(ctx, "core.reminder.create");
  requireModuleAccess(ctx, ref);
  return syncFrom(sourceOf(ctx, options), ref, inputs);
}

/**
 * Cancela UNA serie por su `dedupeKey` (RF-NUC-169 h): la que aún no ha llegado a su hora. Una
 * toma cuya hora ya pasó queda sin confirmar (RF-NUC-169 n). Sin ella, nada.
 */
export async function cancelByKey(ctx: HouseholdContext, dedupeKey: string, options: PortOptions = {}): Promise<void> {
  requirePermission(ctx, "core.reminder.create");
  await cancelByKeyFrom(sourceOf(ctx, options), dedupeKey, { check: (record) => record.ref && requireModuleAccess(ctx, record.ref) });
}

/**
 * Deshace la marca de una toma (RF-NUC-169 ñ): una ocurrencia `CONFIRM` hecha u omitida vuelve a
 * sin confirmar, sin aviso nuevo. Otra cosa, 409 `REMINDER_NOT_CLOSED`. Solo para módulos.
 */
export async function reopen(ctx: HouseholdContext, reminderId: string, options: PortOptions = {}): Promise<ReminderRecord> {
  requirePermission(ctx, "core.reminder.complete");
  return reopenFrom(sourceOf(ctx, options), reminderId, { check: (record) => record.ref && requireModuleAccess(ctx, record.ref) });
}

/**
 * Lo abierto de una entidad: primero las tomas sin confirmar, de la más antigua a la más reciente
 * (RF-NUC-169 k), y después los pendientes por vencimiento. Ninguno con el hogar archivado (están
 * en pausa).
 */
export async function listFor(ctx: HouseholdContext, ref: EntityRef): Promise<ReminderRecord[]> {
  requirePermission(ctx, "core.calendar.read");
  if (ctx.household.status === "ARCHIVED" || (ref.moduleId !== "core" && !ctx.canAccessModule(ref.moduleId))) return [];
  if (ref.moduleId === "core" && ref.entityType === "document" && (await readableDocumentsAmong(ctx.db, ctx, [ref.entityId])).size === 0) return [];
  if (!(await isSeenBy(ctx.db, ref, ctx.member.id))) return [];
  const ofEntity = () => baseQuery(ctx.db).where("refModule", "=", ref.moduleId).where("refType", "=", ref.entityType).where("refId", "=", ref.entityId);
  const unconfirmed = await ofEntity().where("status", "=", "UNCONFIRMED").orderBy("dueAt").orderBy("id").execute();
  const pending = await ofEntity().where("status", "=", "PENDING").orderBy("dueDate").orderBy("dueAt").orderBy("id").execute();
  return withAssignees(ctx.db, [...unconfirmed, ...pending]);
}

/** Fecha futura para posponer, o 422. */
export function assertFuture(until: Date, now: Date): void {
  if (!(until.getTime() > now.getTime())) throw new ValidationError("Elige un momento futuro", { field: "until" });
}
