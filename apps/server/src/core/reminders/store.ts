import {
  areValidLeadTimes,
  areValidWeekdays,
  REMINDER_MAX_OVERDUE_MINUTES,
  REMINDER_MIN_OVERDUE_MINUTES,
  isReminderDate,
  DEFAULT_REMINDER_LEAD_TIMES,
  isModuleId,
  nextReminderOccurrence,
  pendingReminderNotice,
  reminderAnchorOf,
  reminderDueOn,
  reminderDueStart,
  reminderMissedAt,
  scheduledNextOccurrence,
  ValidationError,
  type EntityRef,
  type ReminderSeries,
  type ReminderDue,
  type ReminderMissedPolicy,
  type ReminderRecurrence,
  type ReminderStatus,
  type NextReminderOccurrence,
  DOCUMENT_EXPIRY_REMINDER_KIND,
} from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { jsonb, type TenantDb } from "@/core/db";
import { isOpenToHousehold } from "@/core/entity-visibility";
import { emitFrom } from "@/core/events";
import type { Actor } from "@/core/kernel";
import { withoutMember } from "@fogarr/core/lib/rotation";
import { advanceRotation, loadRotation, loadRotations, rotationAssignee, updateRotation, type RotationRecord } from "./rotation-store";
import { remindersConfig } from "./config";

// Filas de `core_reminder` y lo que se hace con ellas, sin permisos ni textos. ÚNICO sitio
// que las escribe: la API (`reminders.service.ts`), el puerto de los módulos (`port.ts`) y el
// trabajo (`scan.ts`) pasan por aquí. Todo va por el cliente acotado al hogar.

const COLUMNS = [
  "id",
  "refModule",
  "refType",
  "refId",
  "kind",
  "title",
  "titleKey",
  "titleParams",
  "notes",
  "dueDate",
  "dueAt",
  "recurrence",
  "seriesId",
  "anchorDate",
  "anchorTime",
  "leadTimes",
  "status",
  "snoozedUntil",
  "completedAt",
  "completedOn",
  "completedByMemberId",
  "createdByMemberId",
  "dedupeKey",
  "noticedUntil",
  "rotationId",
  "missedPolicy",
  "showInCalendar",
  "overdueNotifyMinutes",
  "createdAt",
  "updatedAt",
] as const;

export type ReminderTitle = { title: string; titleKey?: undefined; titleParams?: undefined } | { title?: undefined; titleKey: string; titleParams?: Record<string, string | number> | undefined };

/** Un recordatorio tal como está guardado (sin traducir). */
export interface ReminderRecord {
  id: string;
  ref: EntityRef | null;
  kind: string;
  title: string | null;
  titleKey: string | null;
  titleParams: Record<string, string | number>;
  notes: string | null;
  dueDate: PlainDate | null;
  dueAt: Date | null;
  recurrence: ReminderRecurrence | null;
  seriesId: string | null;
  anchorDate: PlainDate | null;
  anchorTime: string | null;
  leadTimes: number[];
  status: ReminderStatus;
  snoozedUntil: Date | null;
  completedAt: Date | null;
  completedOn: PlainDate | null;
  completedByMemberId: string | null;
  createdByMemberId: string | null;
  dedupeKey: string | null;
  noticedUntil: Date;
  /** Turno (RF-NUC-168): con él, el único asignado es a quien le toca. */
  rotationId: string | null;
  /** Qué pasa si nadie lo marca (RF-NUC-169 c). */
  missedPolicy: ReminderMissedPolicy;
  showInCalendar: boolean;
  overdueNotifyMinutes: number | null;
  createdAt: Date;
  updatedAt: Date;
  assigneeMemberIds: string[];
}

/** Quién cerró un recordatorio, para `core.reminder.completed` y `.skipped` (RF-NUC-169 h). */
export type ReminderCloseOrigin = "USER" | "MODULE" | "SYSTEM";

/** Quién escribe, sin `HouseholdContext`. Vale un `HouseholdJobScope` o un `EventDelivery`. */
export interface ReminderSource {
  householdId: string;
  db: TenantDb;
  /** Sin él, el sistema. */
  actor?: { kind: Actor["kind"]; memberId: string | null };
  now: Date;
}

export const baseQuery = (db: TenantDb) => db.selectFrom("core_reminder").select(COLUMNS);
export type ReminderRow = Awaited<ReturnType<ReturnType<typeof baseQuery>["execute"]>>[number];

/** Vencimiento de un registro: la base de datos garantiza que hay exactamente uno. */
export function dueOf(record: { dueDate: PlainDate | null; dueAt: Date | null }): ReminderDue {
  if (record.dueAt) return { dueDate: null, dueAt: record.dueAt };
  if (record.dueDate) return { dueDate: record.dueDate, dueAt: null };
  throw new Error("recordatorio sin vencimiento");
}

export const sameDue = (a: ReminderDue, b: ReminderDue) => a.dueDate === b.dueDate && a.dueAt?.getTime() === b.dueAt?.getTime();

/** Completa unas filas con sus asignados, de una vez. */
export async function withAssignees(db: TenantDb, rows: readonly ReminderRow[]): Promise<ReminderRecord[]> {
  if (rows.length === 0) return [];
  const assignees = await db
    .selectFrom("core_reminder_assignee")
    .select(["reminderId", "memberId"])
    .where("reminderId", "in", rows.map((row) => row.id))
    .orderBy("memberId")
    .execute();
  const byReminder = new Map<string, string[]>();
  for (const { reminderId, memberId } of assignees) byReminder.set(reminderId, [...(byReminder.get(reminderId) ?? []), memberId]);
  return rows.map(({ refModule, refType, refId, ...row }) => ({
    ...row,
    ref: refModule && refType && refId && (refModule === "core" || isModuleId(refModule)) ? { moduleId: refModule, entityType: refType, entityId: refId } : null,
    // Los escribe solo este fichero, ya validados.
    titleParams: (row.titleParams ?? {}) as Record<string, string | number>,
    recurrence: row.recurrence as ReminderRecurrence | null,
    assigneeMemberIds: byReminder.get(row.id) ?? [],
  }));
}

/**
 * Turno del hogar para lo que crea o cancela recordatorios de una serie o de una entidad
 * (cerrar, declarar, cancelar). Cerrar una ocurrencia INSERTA la siguiente: quien esperase a
 * la fila cerrada no vería la nueva. Se pide antes de leer nada; la baja de un miembro no lo
 * usa (bloquea el hogar: véase `insertAssignees`).
 *
 * Antes del turno, la fila del hogar `FOR KEY SHARE`: insertar la siguiente ocurrencia la pide
 * igualmente (clave foránea), y pedirla DESPUÉS del turno, con la fila del recordatorio y la del
 * turno ya bloqueadas, se cruzaría con quien bloquea el hogar y luego esas filas (la baja de un
 * miembro, que saca a alguien de los turnos) o luego este turno (reabrir el hogar). Así el
 * orden es siempre hogar → turno → filas.
 */
export async function lockSeries(tx: TenantDb): Promise<void> {
  await tx.selectFrom("core_household").select("id").forKeyShare().execute();
  await tx.lockKey("core.reminder");
}

/** Lee uno y lo BLOQUEA hasta el final de la transacción: dos cierres simultáneos van uno detrás de otro. */
export async function lockReminder(tx: TenantDb, where: { id: string } | { dedupeKey: string }): Promise<ReminderRecord | null> {
  const query = "id" in where ? baseQuery(tx).where("id", "=", where.id) : baseQuery(tx).where("dedupeKey", "=", where.dedupeKey);
  const row = await query.forUpdate().executeTakeFirst();
  return row ? ((await withAssignees(tx, [row]))[0] ?? null) : null;
}

export async function householdTimezone(db: TenantDb): Promise<string> {
  return (await db.selectFrom("core_household").select("timezone").executeTakeFirstOrThrow()).timezone;
}

/** Lo que define un recordatorio, venga de una persona o de un módulo. */
export interface ReminderFields {
  heading: ReminderTitle;
  notes: string | null;
  due: ReminderDue;
  recurrence: ReminderRecurrence | null;
  leadTimes: readonly number[];
  /** Con `rotationId`, se ignoran: el asignado lo decide el turno. */
  assigneeMemberIds: readonly string[];
  /** Opciones de turnos y rutinas (RF-NUC-168 y 169). Sin ellas, como siempre. */
  rotationId?: string | null | undefined;
  missedPolicy?: ReminderMissedPolicy | undefined;
  showInCalendar?: boolean | undefined;
  overdueNotifyMinutes?: number | null | undefined;
}

/** Las opciones de rutina con sus valores por defecto. */
export const routineOf = (fields: Pick<ReminderFields, "rotationId" | "missedPolicy" | "showInCalendar" | "overdueNotifyMinutes">) => ({
  rotationId: fields.rotationId ?? null,
  missedPolicy: fields.missedPolicy ?? ("KEEP" as const),
  showInCalendar: fields.showInCalendar ?? true,
  overdueNotifyMinutes: fields.overdueNotifyMinutes ?? null,
});

export function resolveDue(input: { dueDate?: PlainDate | undefined; dueAt?: Date | undefined }): ReminderDue {
  if (input.dueDate !== undefined && input.dueAt === undefined) return { dueDate: input.dueDate, dueAt: null };
  if (input.dueAt !== undefined && input.dueDate === undefined) return { dueDate: null, dueAt: input.dueAt };
  throw new ValidationError("Indica una fecha o una fecha y hora, no las dos", { field: "dueDate" });
}

export const defaultLeadTimes = () => [...DEFAULT_REMINDER_LEAD_TIMES];

/**
 * Reglas que el esquema no puede expresar. Los asignados, miembros ACTIVOS de este hogar. El
 * turno, de este hogar (si no, 422: no se distingue de uno que no existe) y sin asignados fijos.
 */
export async function assertFields(
  db: TenantDb,
  fields: Pick<ReminderFields, "due" | "recurrence" | "leadTimes" | "assigneeMemberIds" | "rotationId" | "missedPolicy" | "overdueNotifyMinutes">,
  timeZone: string,
): Promise<void> {
  const routine = routineOf(fields);
  if (fields.recurrence && !areValidWeekdays(fields.recurrence)) {
    throw new ValidationError("Días de la semana no válidos: sin repetir y solo con repetición semanal", { field: "recurrence.weekdays" });
  }
  if (routine.overdueNotifyMinutes !== null && (routine.overdueNotifyMinutes < REMINDER_MIN_OVERDUE_MINUTES || routine.overdueNotifyMinutes > REMINDER_MAX_OVERDUE_MINUTES)) {
    throw new ValidationError("Margen no válido: de 5 minutos a una semana", { field: "overdueNotifyMinutes" });
  }
  if (routine.overdueNotifyMinutes !== null && fields.due.dueAt === null) throw new ValidationError("El aviso por no marcarlo solo vale con hora", { field: "overdueNotifyMinutes" });
  if (routine.missedPolicy === "SKIP" && fields.recurrence === null) throw new ValidationError("Solo se omite solo un recordatorio que se repite", { field: "missedPolicy" });
  if (routine.missedPolicy === "CONFIRM" && (fields.due.dueAt === null || routine.overdueNotifyMinutes === null)) {
    throw new ValidationError("Una toma necesita hora y margen para quedar sin confirmar", { field: "overdueNotifyMinutes" });
  }
  if (routine.rotationId !== null) {
    if (fields.assigneeMemberIds.length > 0) throw new ValidationError("Por turnos o con asignados fijos, no las dos cosas", { field: "assigneeMemberIds" });
    const exists = await db.selectFrom("core_rotation").select("id").where("id", "=", routine.rotationId).executeTakeFirst();
    if (!exists) throw new ValidationError("Turno no encontrado", { field: "rotationId" });
  }
  if (!isReminderDate(reminderDueOn(fields.due, timeZone))) throw new ValidationError("Fecha fuera de rango", { field: "dueDate" });
  if (!areValidLeadTimes(fields.leadTimes, fields.due.dueAt === null)) {
    throw new ValidationError("Antelaciones no válidas: cinco como mucho y, en un recordatorio de día completo, días enteros", { field: "leadTimes" });
  }
  if (fields.recurrence?.until && fields.recurrence.until < reminderDueOn(fields.due, timeZone)) {
    throw new ValidationError("La repetición termina antes de la primera fecha", { field: "recurrence" });
  }
  await assertActiveMembers(db, fields.assigneeMemberIds);
}

export async function assertActiveMembers(db: TenantDb, memberIds: readonly string[]): Promise<void> {
  const wanted = [...new Set(memberIds)];
  if (wanted.length === 0) return;
  const found = await db.selectFrom("core_member").select("id").where("id", "in", wanted).where("status", "=", "ACTIVE").execute();
  if (found.length !== wanted.length) throw new ValidationError("Solo se puede asignar a miembros activos del hogar", { field: "assigneeMemberIds" });
}

async function insertAssignees(tx: TenantDb, reminderId: string, memberIds: readonly string[]): Promise<void> {
  const unique = [...new Set(memberIds)];
  if (unique.length === 0) return;
  await tx
    .insertInto("core_reminder_assignee")
    .values(unique.map((memberId) => ({ reminderId, memberId })))
    .execute();
  // Una baja simultánea bloquea el hogar y la inserción la espera: al seguir, quien acaba de
  // salir ya no puede quedarse asignado.
  await tx
    .deleteFrom("core_reminder_assignee")
    .where("reminderId", "=", reminderId)
    .where("memberId", "in", (eb) => eb.selectFrom("core_member").select("id").where("status", "<>", "ACTIVE"))
    .execute();
}

const recurrenceJson = (recurrence: ReminderRecurrence | null) =>
  recurrence === null
    ? null
    : jsonb({
        unit: recurrence.unit,
        every: recurrence.every,
        anchor: recurrence.anchor,
        until: recurrence.until ?? null,
        // Solo si los hay: una repetición sin ellos se guarda exactamente como antes.
        ...(recurrence.weekdays && recurrence.weekdays.length > 0 ? { weekdays: [...recurrence.weekdays].sort((a, b) => a - b) } : {}),
      });

/**
 * Asignados de una ocurrencia: los fijos o, con turno, a quien le toca el día de su vencimiento
 * (RF-NUC-168 b). Sin nadie que pueda tenerlo, ninguno.
 */
async function assigneesFor(tx: TenantDb, fields: Pick<ReminderFields, "assigneeMemberIds" | "rotationId" | "due">, ref: EntityRef | null, timeZone: string): Promise<readonly string[]> {
  const rotationId = fields.rotationId ?? null;
  if (rotationId === null) return fields.assigneeMemberIds;
  const rotation = await loadRotation(tx, rotationId);
  if (!rotation) return [];
  const assignee = await rotationAssignee(tx, rotation, reminderDueOn(fields.due, timeZone), ref);
  return assignee === null ? [] : [assignee];
}

const headingColumns = (heading: ReminderTitle) => ({
  title: heading.title ?? null,
  titleKey: heading.titleKey ?? null,
  titleParams: heading.titleKey !== undefined && heading.titleParams ? jsonb(heading.titleParams) : null,
});

interface Origin {
  kind: string;
  ref: EntityRef | null;
  dedupeKey: string | null;
  createdByMemberId: string | null;
  /** Serie a la que pertenece y su ancla; sin ella, si se repite, empieza una nueva. */
  series?: { seriesId: string; anchorDate: PlainDate; anchorTime: string | null } | undefined;
}

async function reload(tx: TenantDb, id: string): Promise<ReminderRecord> {
  const [record] = await withAssignees(tx, [await baseQuery(tx).where("id", "=", id).executeTakeFirstOrThrow()]);
  return record as ReminderRecord;
}

/** Desde cuándo cuentan los avisos de una ocurrencia nueva o movida: ahora o, si es anterior, `noticedSince`. */
const noticedFrom = ({ now, noticedSince }: { now: Date; noticedSince?: Date | undefined }): Date => (noticedSince !== undefined && noticedSince.getTime() < now.getTime() ? noticedSince : now);

/**
 * Inserta un recordatorio pendiente. `noticedUntil = now`: las antelaciones ya pasadas no avisan.
 * Con `noticedSince` (anterior a `now`), sí cuentan los avisos posteriores a ese instante: la
 * ocurrencia que crea el trabajo conserva el aviso de su hora (RF-NUC-169 c).
 */
export async function insertReminder(
  tx: TenantDb,
  fields: ReminderFields,
  origin: Origin,
  context: { timeZone: string; now: Date; noticedSince?: Date | undefined },
  id: string = createId(),
): Promise<ReminderRecord> {
  const series = fields.recurrence === null ? null : (origin.series ?? { seriesId: id, ...reminderAnchorOf(fields.due, context.timeZone) });
  const routine = routineOf(fields);
  const noticedUntil = noticedFrom(context);
  const assignees = await assigneesFor(tx, fields, origin.ref, context.timeZone);
  await tx
    .insertInto("core_reminder")
    .values({
      id,
      refModule: origin.ref?.moduleId ?? null,
      refType: origin.ref?.entityType ?? null,
      refId: origin.ref?.entityId ?? null,
      kind: origin.kind,
      ...headingColumns(fields.heading),
      notes: fields.notes,
      dueDate: fields.due.dueDate,
      dueAt: fields.due.dueAt,
      recurrence: recurrenceJson(fields.recurrence),
      seriesId: series?.seriesId ?? null,
      anchorDate: series?.anchorDate ?? null,
      anchorTime: series?.anchorTime ?? null,
      leadTimes: [...fields.leadTimes],
      createdByMemberId: origin.createdByMemberId,
      dedupeKey: origin.dedupeKey,
      noticedUntil,
      ...routine,
      createdAt: context.now,
      updatedAt: context.now,
    })
    .execute();
  await insertAssignees(tx, id, assignees);
  return reload(tx, id);
}

const paceKey = (recurrence: ReminderRecurrence | null) =>
  recurrence === null ? "" : JSON.stringify([recurrence.unit, recurrence.every, recurrence.anchor, ...(recurrence.weekdays?.length ? [[...recurrence.weekdays].sort((a, b) => a - b)] : [])]);
const sortedKey = (values: readonly string[]) => JSON.stringify([...new Set(values)].sort());

const headingKey = (heading: { title?: string | null | undefined; titleKey?: string | null | undefined; titleParams?: Record<string, string | number> | undefined }) =>
  JSON.stringify([heading.title ?? null, heading.titleKey ?? null, Object.entries(heading.titleParams ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))]);

/**
 * Deja un recordatorio (bloqueado) como dice `fields`, y pendiente si estaba cancelado. Sin
 * cambios no escribe nada. Cambiar la fecha reinicia los avisos y quita el aplazamiento;
 * cambiar la fecha o el ritmo de la repetición (no su final) vuelve a anclar la serie.
 */
export async function applyFields(tx: TenantDb, current: ReminderRecord, fields: ReminderFields, context: { timeZone: string; now: Date; noticedSince?: Date | undefined; kind?: string; ref?: EntityRef }): Promise<ReminderRecord> {
  const reopened = current.status === "CANCELLED";
  const dueChanged = !sameDue(dueOf(current), fields.due);
  const routine = routineOf(fields);
  const routineChanged =
    routine.rotationId !== current.rotationId ||
    routine.missedPolicy !== current.missedPolicy ||
    routine.showInCalendar !== current.showInCalendar ||
    routine.overdueNotifyMinutes !== current.overdueNotifyMinutes;
  // Con turno, el asignado sale de él (y de la fecha, en `DAY` y `WEEK`).
  if (routine.rotationId !== null) fields = { ...fields, assigneeMemberIds: await assigneesFor(tx, fields, context.ref ?? current.ref, context.timeZone) };
  const reanchor = dueChanged || paceKey(current.recurrence) !== paceKey(fields.recurrence);
  const seriesChanged = reanchor || (current.recurrence?.until ?? null) !== (fields.recurrence?.until ?? null);
  const leadTimesChanged = JSON.stringify(current.leadTimes) !== JSON.stringify(fields.leadTimes);
  const assigneesChanged = sortedKey(current.assigneeMemberIds) !== sortedKey(fields.assigneeMemberIds);
  const refChanged = context.ref !== undefined && (context.ref.moduleId !== current.ref?.moduleId || context.ref.entityType !== current.ref.entityType || context.ref.entityId !== current.ref.entityId);
  const otherChanged = headingKey(current) !== headingKey(fields.heading) || current.notes !== fields.notes || refChanged || (context.kind !== undefined && context.kind !== current.kind);
  if (!reopened && !seriesChanged && !leadTimesChanged && !assigneesChanged && !otherChanged && !routineChanged) return current;

  const anchor = reanchor ? reminderAnchorOf(fields.due, context.timeZone) : current;
  // Unas antelaciones nuevas que ya han pasado no avisan; pero si hay un aviso vencido a la
  // espera del siguiente pase, cambiarlas no lo descarta.
  const owed = pendingReminderNotice({ ...current, due: dueOf(current) }, context.timeZone, context.now) !== null;
  await tx
    .updateTable("core_reminder")
    .set({
      ...headingColumns(fields.heading),
      notes: fields.notes,
      ...(context.kind === undefined ? {} : { kind: context.kind }),
      ...(context.ref === undefined ? {} : { refModule: context.ref.moduleId, refType: context.ref.entityType, refId: context.ref.entityId }),
      leadTimes: [...fields.leadTimes],
      ...(routineChanged ? routine : {}),
      ...(seriesChanged
        ? {
            dueDate: fields.due.dueDate,
            dueAt: fields.due.dueAt,
            recurrence: recurrenceJson(fields.recurrence),
            seriesId: fields.recurrence === null ? null : (current.seriesId ?? current.id),
            anchorDate: fields.recurrence === null ? null : anchor.anchorDate,
            anchorTime: fields.recurrence === null ? null : anchor.anchorTime,
          }
        : {}),
      ...(dueChanged || reopened ? { snoozedUntil: null } : {}),
      ...(dueChanged || reopened ? { noticedUntil: noticedFrom(context) } : leadTimesChanged && !owed ? { noticedUntil: context.now } : {}),
      ...(reopened ? { status: "PENDING" as const, completedAt: null, completedByMemberId: null } : {}),
      updatedAt: context.now,
    })
    .where("id", "=", current.id)
    .execute();
  if (assigneesChanged) {
    const kept = new Set(current.assigneeMemberIds);
    const wanted = new Set(fields.assigneeMemberIds);
    // Primero los nuevos: insertar espera a una baja en curso, y hacerlo con filas ya borradas
    // (que la baja también borra) las bloquearía entre sí.
    await insertAssignees(tx, current.id, [...wanted].filter((id) => !kept.has(id)));
    const removed = [...kept].filter((id) => !wanted.has(id));
    if (removed.length > 0) await tx.deleteFrom("core_reminder_assignee").where("reminderId", "=", current.id).where("memberId", "in", removed).execute();
  }
  return reload(tx, current.id);
}

/** Referencia de un recordatorio en avisos y actividad: su entidad o, en los manuales, él mismo. */
export const refOf = (record: Pick<ReminderRecord, "id" | "ref">): EntityRef => record.ref ?? { moduleId: "core", entityType: "reminder", entityId: record.id };

/** El título como parámetro de un texto: tal cual, o su clave para traducirla al leer. */
export const titleParam = (record: Pick<ReminderRecord, "title" | "titleKey" | "titleParams">): string | { i18n: string; params: Record<string, string | number> } =>
  record.titleKey === null ? (record.title ?? "") : { i18n: record.titleKey, params: record.titleParams };

/** Lo que queda en la actividad al cerrarlo: ni «DNI de Ana» ni el nombre de un medicamento (`privateReminderTitles`). */
function activityTitle(record: ReminderRecord): ReturnType<typeof titleParam> {
  if (record.kind === DOCUMENT_EXPIRY_REMINDER_KIND) return { i18n: "core.documents.expiry.activityTitle", params: {} };
  const { ref } = record;
  const entity = ref && remindersConfig().descriptors?.find((module) => module.id === ref.moduleId)?.entities.find((item) => item.type === ref.entityType);
  return entity?.privateReminderTitles ? { i18n: entity.labelKey, params: {} } : titleParam(record);
}

/** ¿Se cerró ya en esta serie una ocurrencia con ese vencimiento? */
export async function isClosedInSeries(db: TenantDb, seriesId: string, due: ReminderDue): Promise<boolean> {
  const query = db.selectFrom("core_reminder").select("id").where("seriesId", "=", seriesId).where("status", "in", ["DONE", "SKIPPED", "UNCONFIRMED"]);
  const row = await (due.dueAt === null ? query.where("dueDate", "=", due.dueDate) : query.where("dueAt", "=", due.dueAt)).limit(1).executeTakeFirst();
  return row !== undefined;
}

/** La ocurrencia pendiente de la serie, si la hay. */
export async function pendingOfSeries(db: TenantDb, seriesId: string | null): Promise<ReminderRecord | null> {
  if (seriesId === null) return null;
  const row = await baseQuery(db).where("seriesId", "=", seriesId).where("status", "=", "PENDING").executeTakeFirst();
  return row ? ((await withAssignees(db, [row]))[0] ?? null) : null;
}

/** Lo que hereda la siguiente ocurrencia de una serie. */
function nextFields(current: ReminderRecord, due: ReminderDue): ReminderFields {
  return {
    heading: current.titleKey === null ? { title: current.title ?? "" } : { titleKey: current.titleKey, titleParams: current.titleParams },
    notes: current.notes,
    due,
    recurrence: current.recurrence,
    leadTimes: current.leadTimes,
    // Con turno, `insertReminder` pone a quien le toca entonces.
    assigneeMemberIds: current.rotationId === null ? current.assigneeMemberIds : [],
    rotationId: current.rotationId,
    missedPolicy: current.missedPolicy,
    showInCalendar: current.showInCalendar,
    overdueNotifyMinutes: current.overdueNotifyMinutes,
  };
}

/**
 * `OCCURRENCE`: al cerrar una ocurrencia PENDIENTE (hecha, omitida o sin confirmar) el turno
 * pasa al siguiente, una sola vez (RF-NUC-168 c): quien llama tiene `lockSeries` y la fila
 * bloqueada, y la ocurrencia deja de estar pendiente en la misma transacción.
 */
async function moveTurn(tx: TenantDb, current: ReminderRecord, now: Date): Promise<void> {
  if (current.rotationId === null) return;
  const rotation = await loadRotation(tx, current.rotationId, { forUpdate: true });
  if (rotation) await advanceRotation(tx, rotation, current.ref, now);
}

/** Crea la ocurrencia siguiente de una serie, que hereda la clave de deduplicación. */
async function insertNext(tx: TenantDb, current: ReminderRecord, occurrence: NextReminderOccurrence, context: { timeZone: string; now: Date; noticedSince?: Date | undefined }): Promise<ReminderRecord> {
  return insertReminder(
    tx,
    nextFields(current, occurrence.due),
    {
      kind: current.kind,
      ref: current.ref,
      dedupeKey: current.dedupeKey,
      createdByMemberId: current.createdByMemberId,
      series: { seriesId: current.seriesId as string, anchorDate: occurrence.anchorDate, anchorTime: occurrence.anchorTime },
    },
    context,
  );
}

export interface CloseOptions {
  origin?: ReminderCloseOrigin | undefined;
  /**
   * La siguiente ya calculada (el salto automático de una rutina va a la VIGENTE, no a la que
   * diría `nextReminderOccurrence`) y desde cuándo cuentan sus avisos. `null`: sin siguiente.
   */
  next?: { occurrence: NextReminderOccurrence | null; noticedSince?: Date | undefined } | undefined;
}

/**
 * Cierra un recordatorio abierto y bloqueado (hecho u omitido).
 *
 * - PENDIENTE: si se repite, crea el siguiente, que hereda su clave de deduplicación (así la
 *   clave señala siempre al vivo), y con turno `OCCURRENCE` el turno pasa al siguiente antes de
 *   crearlo, así que el siguiente nace asignado a quien le toca entonces.
 * - SIN CONFIRMAR (RF-NUC-169 j): cierra solo esa ocurrencia; no crea otra ni mueve el turno
 *   (ya lo hizo al quedar sin confirmar).
 */
export async function closeReminder(
  source: ReminderSource,
  current: ReminderRecord,
  closing: { kind: "complete" | "skip"; on: PlainDate; /** Cuándo se hizo, si no es ahora (una toma sin confirmar). */ at?: Date },
  timeZone: string,
  options: CloseOptions = {},
): Promise<{ reminder: ReminderRecord; next: ReminderRecord | null }> {
  const { db: tx, now, actor = SYSTEM_ACTOR } = source;
  const { recurrence, anchorDate, seriesId } = current;
  const open = current.status === "PENDING";
  if (!open && current.status !== "UNCONFIRMED") throw new Error(`closeReminder: recordatorio no abierto (${current.status})`);
  let occurrence: NextReminderOccurrence | null = null;
  if (open && recurrence && anchorDate && seriesId) {
    occurrence =
      options.next !== undefined
        ? options.next.occurrence
        : nextReminderOccurrence({ recurrence, anchorDate, anchorTime: current.anchorTime }, dueOf(current), closing, { timeZone, now });
  }
  const done = closing.kind === "complete";
  await tx
    .updateTable("core_reminder")
    .set({
      status: done ? "DONE" : "SKIPPED",
      completedAt: closing.at ?? now,
      completedOn: done ? closing.on : null,
      completedByMemberId: actor.memberId,
      ...(occurrence ? { dedupeKey: null } : {}),
      updatedAt: now,
    })
    .where("id", "=", current.id)
    .execute();

  if (open) await moveTurn(tx, current, now);
  const next = occurrence && seriesId ? await insertNext(tx, current, occurrence, { timeZone, now, noticedSince: options.next?.noticedSince }) : null;
  await emitFrom(
    { householdId: tx.householdId, db: tx, actor, now },
    done ? "core.reminder.completed" : "core.reminder.skipped",
    {
      reminderId: current.id,
      ...(current.ref ? { ref: current.ref } : {}),
      kind: current.kind,
      ...(current.dedupeKey === null ? {} : { dedupeKey: current.dedupeKey }),
      ...(done ? { completedOn: closing.on } : {}),
      completedByMemberId: actor.memberId,
      ...(next ? { nextReminderId: next.id } : {}),
      ...(options.origin ? { origin: options.origin } : {}),
    },
    // De algo que no ve todo el hogar no queda rastro: al pasarlo al hogar se vería cómo se llamaba.
    { ref: refOf(current), summaryParams: { title: activityTitle(current) }, audit: await isOpenToHousehold(tx, current.ref) },
  );
  return { reminder: await reload(tx, current.id), next };
}

/**
 * Una toma PENDIENTE y bloqueada que nadie marcó a tiempo pasa a SIN CONFIRMAR (RF-NUC-169 j):
 * nunca a omitida. Si se repite, crea la siguiente (`next`, ya calculada por quien llama), que se
 * queda con la clave de deduplicación; si no, la clave queda libre. Con turno `OCCURRENCE`, el
 * turno pasa al siguiente. Emite `core.reminder.unconfirmed`; el aviso lo da quien llama.
 */
export async function markUnconfirmed(
  source: ReminderSource,
  current: ReminderRecord,
  timeZone: string,
  next: { occurrence: NextReminderOccurrence | null; noticedSince?: Date | undefined },
): Promise<{ reminder: ReminderRecord; next: ReminderRecord | null }> {
  const { db: tx, now, actor = SYSTEM_ACTOR } = source;
  if (current.status !== "PENDING" || current.missedPolicy !== "CONFIRM" || current.dueAt === null) throw new Error("markUnconfirmed: solo una toma pendiente con hora");
  await tx
    .updateTable("core_reminder")
    .set({ status: "UNCONFIRMED", snoozedUntil: null, ...(next.occurrence && current.seriesId ? { dedupeKey: null } : {}), noticedUntil: now, updatedAt: now })
    .where("id", "=", current.id)
    .execute();
  await moveTurn(tx, current, now);
  // Sin siguiente, la clave se queda en ella: volver a declararla con la misma hora no la resucita.
  const created = next.occurrence && current.seriesId ? await insertNext(tx, current, next.occurrence, { timeZone, now, noticedSince: next.noticedSince }) : null;
  await emitFrom({ householdId: tx.householdId, db: tx, actor, now }, "core.reminder.unconfirmed", {
    reminderId: current.id,
    ...(current.ref ? { ref: current.ref } : {}),
    kind: current.kind,
    ...(current.dedupeKey === null ? {} : { dedupeKey: current.dedupeKey }),
    dueAt: current.dueAt.toISOString(),
    ...(created ? { nextReminderId: created.id } : {}),
  });
  return { reminder: await reload(tx, current.id), next: created };
}

/**
 * Deshace la marca de una toma (`reopen`, RF-NUC-169 ñ): una ocurrencia `CONFIRM` hecha u omitida
 * vuelve a SIN CONFIRMAR, sin aviso nuevo. No toca la siguiente ni el turno. Bloqueada.
 *
 * Si su hora aún no ha llegado no puede estar «sin confirmar» (no avisaría a su hora): su cierre se
 * retira, como si no hubiera existido, y el módulo vuelve a declararla con su clave, que mueve a ella
 * la pendiente de la serie. Con turno no: ya pasó al siguiente y volver a declararla se lo daría a otro.
 */
export async function reopenRecord(tx: TenantDb, current: ReminderRecord, now: Date): Promise<ReminderRecord> {
  if (current.missedPolicy !== "CONFIRM" || (current.status !== "DONE" && current.status !== "SKIPPED")) throw new Error("reopenRecord: solo una toma hecha u omitida");
  const isEarly = current.rotationId === null && current.dueAt !== null && current.dueAt.getTime() > now.getTime();
  await tx
    .updateTable("core_reminder")
    .set({ status: isEarly ? "CANCELLED" : "UNCONFIRMED", completedAt: isEarly ? now : null, completedOn: null, completedByMemberId: null, noticedUntil: now, updatedAt: now })
    .where("id", "=", current.id)
    .execute();
  return reload(tx, current.id);
}

/**
 * Vuelve a calcular a quién le toca cada ocurrencia PENDIENTE de una rotación (al cambiarla o
 * al salir alguien de ella). Devuelve las que se han quedado sin nadie.
 */
export async function reassignRotationReminders(tx: TenantDb, rotation: RotationRecord, timeZone: string): Promise<ReminderRecord[]> {
  const rows = await baseQuery(tx).where("rotationId", "=", rotation.id).where("status", "=", "PENDING").forUpdate().execute();
  const orphaned: ReminderRecord[] = [];
  for (const record of await withAssignees(tx, rows)) {
    const assignee = await rotationAssignee(tx, rotation, reminderDueOn(dueOf(record), timeZone), record.ref);
    const wanted = assignee === null ? [] : [assignee];
    if (sortedKey(wanted) !== sortedKey(record.assigneeMemberIds)) {
      await tx.deleteFrom("core_reminder_assignee").where("reminderId", "=", record.id).execute();
      await insertAssignees(tx, record.id, wanted);
    }
    if (wanted.length === 0) orphaned.push(record);
  }
  return orphaned;
}

/**
 * Efecto de una baja sobre los turnos (RF-NUC-168 g): sale de todas las rotaciones y, si era su
 * turno, pasa al siguiente; lo pendiente se reasigna. Devuelve los recordatorios que se han
 * quedado sin nadie, para que quien llama avise a `OWNER` y `ADMIN`. En la transacción de la baja,
 * DESPUÉS de dejar al miembro fuera de `ACTIVE`.
 */
export async function removeMemberFromRotations(tx: TenantDb, memberId: string, now: Date): Promise<ReminderRecord[]> {
  const ids = await tx.selectFrom("core_rotation_member").select("rotationId").where("memberId", "=", memberId).execute();
  if (ids.length === 0) return [];
  const timeZone = await householdTimezone(tx);
  const orphaned: ReminderRecord[] = [];
  for (const rotation of await loadRotations(tx, { ids: ids.map((row) => row.rotationId) })) {
    const locked = (await loadRotation(tx, rotation.id, { forUpdate: true })) ?? rotation;
    const { memberIds, currentMemberId } = withoutMember(locked, memberId);
    const updated = await updateRotation(tx, locked, { mode: locked.mode, memberIds, anchorDate: locked.anchorDate, currentMemberId }, now);
    orphaned.push(...(await reassignRotationReminders(tx, updated, timeZone)));
  }
  return orphaned;
}

const SYSTEM_ACTOR = { kind: "system", memberId: null } as const;

/** Pospone los avisos de uno PENDIENTE y bloqueado. */
export async function snoozeReminderRecord(tx: TenantDb, current: ReminderRecord, until: Date, now: Date): Promise<ReminderRecord> {
  await tx.updateTable("core_reminder").set({ snoozedUntil: until, updatedAt: now }).where("id", "=", current.id).execute();
  return reload(tx, current.id);
}

/**
 * Efecto de una baja (RF-NUC-39): deja de estar asignado a lo pendiente. Lo cerrado conserva
 * a quién estaba asignado. La llama `removeMember` en su transacción.
 */
export async function unassignMember(tx: TenantDb, memberId: string): Promise<void> {
  await tx
    .deleteFrom("core_reminder_assignee")
    .where("memberId", "=", memberId)
    .where("reminderId", "in", (eb) => eb.selectFrom("core_reminder").select("id").where("status", "in", ["PENDING", "UNCONFIRMED"]))
    .execute();
}

/**
 * Al reactivar un módulo o reabrir un hogar: lo que tocaba avisar durante la pausa se da por
 * descartado (RF-NUC-86). Las rutinas que vencieron entonces saltan a la ocurrencia vigente y las
 * tomas cuyo margen pasó quedan sin confirmar, sin crear las intermedias y sin avisar
 * (RF-NUC-169 m). En la misma transacción que el cambio.
 */
export async function discardMissedNotices(tx: TenantDb, now: Date, moduleId?: string): Promise<void> {
  await catchUpPausedRoutines(tx, now, moduleId);
  let query = tx.updateTable("core_reminder").set({ noticedUntil: now, updatedAt: now }).where("status", "=", "PENDING").where("noticedUntil", "<", now);
  if (moduleId !== undefined) query = query.where("refModule", "=", moduleId);
  await query.execute();
}

// ---------------------------------------------------------------------------------------
// Rutinas y tomas que nadie marca (RF-NUC-169 c, j y m). El trabajo (`routines.ts`) y la
// reactivación tras una pausa calculan aquí adónde salta la serie.

/** Módulos activos en el hogar y no retirados de la instancia: los demás están en pausa (RF-NUC-86). */
export async function activeReminderModules(db: TenantDb): Promise<string[]> {
  const enabled = await db.selectFrom("core_household_module").select("moduleId").where("enabled", "=", true).execute();
  const retired = remindersConfig().disabledModules ?? [];
  return enabled.map((row) => row.moduleId).filter((moduleId) => !retired.some((disabled) => disabled === moduleId));
}

const seriesOf = (record: ReminderRecord): ReminderSeries | null =>
  record.recurrence && record.anchorDate ? { recurrence: record.recurrence, anchorDate: record.anchorDate, anchorTime: record.anchorTime } : null;

/** La que el calendario pone tras `due`; con `endless`, aunque la serie ya haya terminado. */
function calendarNext(series: ReminderSeries, due: ReminderDue, timeZone: string, endless = false): NextReminderOccurrence | null {
  return scheduledNextOccurrence(endless ? { ...series, recurrence: { ...series.recurrence, until: null } } : series, due, timeZone);
}

const startsBy = (occurrence: NextReminderOccurrence, timeZone: string, now: Date) => reminderDueStart(occurrence.due, timeZone).getTime() <= now.getTime();

/**
 * Salto de una rutina `SKIP` pendiente (RF-NUC-169 c): `null` mientras no llegue la ocurrencia
 * siguiente del calendario. Si ya llegó, la VIGENTE (la última que ya ha empezado: tras una
 * parada no se crean las intermedias), o `null` si la serie terminó antes, y el vencimiento de la
 * anterior a ella, desde el que cuentan sus avisos.
 */
export function routineJump(record: ReminderRecord, timeZone: string, now: Date): { occurrence: NextReminderOccurrence | null; previous: ReminderDue } | null {
  const series = seriesOf(record);
  if (series === null) return null;
  const { until } = series.recurrence;
  const beyond = (occurrence: NextReminderOccurrence) => Boolean(until) && reminderDueOn(occurrence.due, timeZone) > (until as PlainDate);
  let previous = dueOf(record);
  // La siguiente que la omite se mira sin el final de la serie: la última también se omite sola.
  let current = calendarNext(series, previous, timeZone, true);
  if (current === null || !startsBy(current, timeZone, now)) return null;
  if (beyond(current)) return { occurrence: null, previous };
  for (;;) {
    const following = calendarNext({ ...series, anchorDate: current.anchorDate }, current.due, timeZone, true);
    // Tras una parada, la última de la serie que ya empezó es la vigente.
    if (following === null || !startsBy(following, timeZone, now) || beyond(following)) break;
    previous = current.due;
    current = following;
  }
  return { occurrence: current, previous };
}

/** La siguiente de una toma en su calendario (con el final de la serie), o `null`. */
export function tomaNext(record: Pick<ReminderRecord, "recurrence" | "anchorDate" | "anchorTime" | "dueDate" | "dueAt">, timeZone: string): NextReminderOccurrence | null {
  const series = seriesOf(record as ReminderRecord);
  return series === null ? null : calendarNext(series, dueOf(record), timeZone);
}

/** Cuándo queda sin confirmar una toma `CONFIRM` que nadie marca (RF-NUC-169 j), o `null`. */
export function tomaMissedAt(record: Pick<ReminderRecord, "recurrence" | "anchorDate" | "anchorTime" | "dueDate" | "dueAt" | "missedPolicy" | "overdueNotifyMinutes">, timeZone: string): Date | null {
  return reminderMissedAt({ due: dueOf(record), missedPolicy: record.missedPolicy, overdueNotifyMinutes: record.overdueNotifyMinutes }, tomaNext(record, timeZone)?.due ?? null, timeZone);
}

/**
 * Tras una pausa, la primera toma del calendario posterior a `record` que todavía no ha quedado
 * sin confirmar: la serie salta a ella sin crear las intermedias (RF-NUC-169 m). `null` si la
 * serie terminó.
 */
function tomaAfterPause(record: ReminderRecord, timeZone: string, now: Date): NextReminderOccurrence | null {
  const series = seriesOf(record);
  if (series === null) return null;
  let occurrence = calendarNext(series, dueOf(record), timeZone);
  while (occurrence !== null) {
    const step = { ...record, ...occurrence.due, anchorDate: occurrence.anchorDate };
    const missedAt = tomaMissedAt(step, timeZone);
    if (missedAt === null || missedAt.getTime() > now.getTime()) return occurrence;
    occurrence = tomaNext(step, timeZone);
  }
  return null;
}

/**
 * Rutinas y tomas de lo que se reactiva (un módulo, o todo el hogar: sus manuales y sus módulos
 * activos): las rutinas cuya siguiente ya llegó se omiten y saltan a la vigente; las tomas cuyo
 * margen pasó quedan sin confirmar y la serie salta a la primera que aún no lo ha hecho. Sin
 * avisos: lo que se crea empieza a contar desde ahora.
 */
async function catchUpPausedRoutines(tx: TenantDb, now: Date, moduleId?: string): Promise<void> {
  await lockSeries(tx);
  const timeZone = await householdTimezone(tx);
  let query = baseQuery(tx).where("status", "=", "PENDING").where("missedPolicy", "in", ["SKIP", "CONFIRM"]);
  if (moduleId !== undefined) {
    query = query.where("refModule", "=", moduleId);
  } else {
    const active = await activeReminderModules(tx);
    query = query.where((eb) => eb.or([eb("refModule", "is", null), ...(active.length > 0 ? [eb("refModule", "in", active)] : [])]));
  }
  const rows = await query.orderBy("id").forUpdate().execute();
  const source: ReminderSource = { householdId: tx.householdId, db: tx, now };
  for (const record of await withAssignees(tx, rows)) {
    if (record.missedPolicy === "SKIP") {
      const jump = routineJump(record, timeZone, now);
      if (jump) await closeReminder(source, record, { kind: "skip", on: reminderDueOn(dueOf(record), timeZone) }, timeZone, { origin: "SYSTEM", next: { occurrence: jump.occurrence } });
    } else if (record.dueAt !== null) {
      const missedAt = tomaMissedAt(record, timeZone);
      if (missedAt !== null && missedAt.getTime() <= now.getTime()) await markUnconfirmed(source, record, timeZone, { occurrence: tomaAfterPause(record, timeZone, now) });
    }
  }
}
