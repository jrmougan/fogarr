import { MANUAL_REMINDER_KIND, NotFoundError, ValidationError, type EntityRef, type ReminderRecurrence } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { readableDocumentsAmong } from "@/core/document-access";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ReminderError, remindersConfig } from "./config";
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
  /** Un módulo usa siempre `titleKey`: cada destinatario lo lee en su idioma. */
} & ReminderTitle;

export interface PortOptions {
  /** Cliente de la transacción de quien escribe la entidad: si se deshace, el recordatorio también. */
  tx?: TenantDb | undefined;
}

const MAX_KEY = 160;
const MAX_TEXT = 200;

function assertDeclaration(input: ReminderInput): void {
  const { descriptors, hasMessage } = remindersConfig();
  const { ref, kind, dedupeKey } = input;
  if (descriptors) {
    const entity = descriptors.find((descriptor) => descriptor.id === ref.moduleId)?.entities.find((candidate) => candidate.type === ref.entityType);
    if (!entity?.remindable) throw new ReminderError(`La entidad ${ref.moduleId}.${ref.entityType} no admite recordatorios (remindable)`);
  }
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
    };
    await assertFields(tx, fields, timeZone);
    const current = await lockReminder(tx, { dedupeKey: input.dedupeKey });
    if (current && current.ref?.moduleId !== input.ref.moduleId) throw new ReminderError(`dedupeKey de otro módulo: ${input.dedupeKey}`);
    if (current && (current.status === "PENDING" || current.status === "CANCELLED")) {
      // Volver a declarar una serie con la fecha de una ocurrencia ya cerrada no la hace
      // retroceder: la que está pendiente es posterior.
      if (current.seriesId && !sameDue(dueOf(current), fields.due) && (await isClosedInSeries(tx, current.seriesId, fields.due))) fields.due = dueOf(current);
      return applyFields(tx, current, fields, { timeZone, now, kind: input.kind, ref: input.ref });
    }
    if (current) {
      // Ya hecho u omitido. Con la misma fecha no hay nada que declarar: volver a hacerlo (un
      // trabajo de reconciliación) no lo resucita. Con otra es el siguiente ciclo: se queda
      // con la clave y el cerrado pasa al historial.
      if (sameDue(dueOf(current), fields.due)) return current;
      await tx.updateTable("core_reminder").set({ dedupeKey: null, updatedAt: now }).where("id", "=", current.id).execute();
    }
    return insertReminder(tx, fields, { kind: input.kind, ref: input.ref, dedupeKey: input.dedupeKey, createdByMemberId: source.actor?.memberId ?? null }, { timeZone, now });
  });
}

const cancelPending = (tx: TenantDb, ref: EntityRef, now: Date) =>
  tx
    .updateTable("core_reminder")
    .set({ status: "CANCELLED", completedAt: now, snoozedUntil: null, updatedAt: now })
    .where("status", "=", "PENDING")
    .where("refModule", "=", ref.moduleId)
    .where("refType", "=", ref.entityType)
    .where("refId", "=", ref.entityId);

/** Como `cancelFor`, sin contexto de hogar. */
export async function cancelForFrom(source: ReminderSource, ref: EntityRef, kind?: string): Promise<void> {
  await source.db.transaction(async (tx) => {
    await lockSeries(tx);
    let query = cancelPending(tx, ref, source.now);
    if (kind !== undefined) query = query.where("kind", "=", kind);
    await query.execute();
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
    let stale = cancelPending(tx, ref, source.now).where("dedupeKey", "is not", null);
    if (keys.length > 0) stale = stale.where("dedupeKey", "not in", keys);
    await stale.execute();
    return records;
  });
}

/** `Omit` que conserva las alternativas de una unión (título o clave). */
type Omit2<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function sourceOf(ctx: HouseholdContext, options: PortOptions): ReminderSource {
  return { householdId: ctx.householdId, db: options.tx ?? ctx.db, actor: { kind: ctx.actor.kind, memberId: ctx.member.id }, now: ctx.now };
}

function requireModuleAccess(ctx: HouseholdContext, ref: EntityRef): void {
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

/** Los pendientes de una entidad, por vencimiento. Ninguno con el hogar archivado (están en pausa). */
export async function listFor(ctx: HouseholdContext, ref: EntityRef): Promise<ReminderRecord[]> {
  requirePermission(ctx, "core.calendar.read");
  if (ctx.household.status === "ARCHIVED" || (ref.moduleId !== "core" && !ctx.canAccessModule(ref.moduleId))) return [];
  if (ref.moduleId === "core" && ref.entityType === "document" && (await readableDocumentsAmong(ctx.db, ctx, [ref.entityId])).size === 0) return [];
  const rows = await baseQuery(ctx.db)
    .where("status", "=", "PENDING")
    .where("refModule", "=", ref.moduleId)
    .where("refType", "=", ref.entityType)
    .where("refId", "=", ref.entityId)
    .orderBy("dueDate")
    .orderBy("dueAt")
    .orderBy("id")
    .execute();
  return withAssignees(ctx.db, rows);
}

/** Fecha futura para posponer, o 422. */
export function assertFuture(until: Date, now: Date): void {
  if (!(until.getTime() > now.getTime())) throw new ValidationError("Elige un momento futuro", { field: "until" });
}
