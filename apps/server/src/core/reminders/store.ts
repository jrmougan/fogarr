import {
  areValidLeadTimes,
  isReminderDate,
  DEFAULT_REMINDER_LEAD_TIMES,
  isModuleId,
  nextReminderOccurrence,
  pendingReminderNotice,
  reminderAnchorOf,
  reminderDueOn,
  ValidationError,
  type EntityRef,
  type ReminderDue,
  type ReminderRecurrence,
  type ReminderStatus, DOCUMENT_EXPIRY_REMINDER_KIND } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { jsonb, type TenantDb } from "@/core/db";
import { emitFrom } from "@/core/events";
import type { Actor } from "@/core/kernel";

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
  createdAt: Date;
  updatedAt: Date;
  assigneeMemberIds: string[];
}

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
 */
export const lockSeries = (tx: TenantDb) => tx.lockKey("core.reminder");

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
  assigneeMemberIds: readonly string[];
}

export function resolveDue(input: { dueDate?: PlainDate | undefined; dueAt?: Date | undefined }): ReminderDue {
  if (input.dueDate !== undefined && input.dueAt === undefined) return { dueDate: input.dueDate, dueAt: null };
  if (input.dueAt !== undefined && input.dueDate === undefined) return { dueDate: null, dueAt: input.dueAt };
  throw new ValidationError("Indica una fecha o una fecha y hora, no las dos", { field: "dueDate" });
}

export const defaultLeadTimes = () => [...DEFAULT_REMINDER_LEAD_TIMES];

/** Reglas que el esquema no puede expresar. Los asignados, miembros ACTIVOS de este hogar. */
export async function assertFields(db: TenantDb, fields: Pick<ReminderFields, "due" | "recurrence" | "leadTimes" | "assigneeMemberIds">, timeZone: string): Promise<void> {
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
  recurrence === null ? null : jsonb({ unit: recurrence.unit, every: recurrence.every, anchor: recurrence.anchor, until: recurrence.until ?? null });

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

/** Inserta un recordatorio pendiente. `noticedUntil = now`: las antelaciones ya pasadas no avisan. */
export async function insertReminder(tx: TenantDb, fields: ReminderFields, origin: Origin, context: { timeZone: string; now: Date }, id: string = createId()): Promise<ReminderRecord> {
  const series = fields.recurrence === null ? null : (origin.series ?? { seriesId: id, ...reminderAnchorOf(fields.due, context.timeZone) });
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
      noticedUntil: context.now,
      createdAt: context.now,
      updatedAt: context.now,
    })
    .execute();
  await insertAssignees(tx, id, fields.assigneeMemberIds);
  return reload(tx, id);
}

const paceKey = (recurrence: ReminderRecurrence | null) => (recurrence === null ? "" : JSON.stringify([recurrence.unit, recurrence.every, recurrence.anchor]));
const sortedKey = (values: readonly string[]) => JSON.stringify([...new Set(values)].sort());

const headingKey = (heading: { title?: string | null | undefined; titleKey?: string | null | undefined; titleParams?: Record<string, string | number> | undefined }) =>
  JSON.stringify([heading.title ?? null, heading.titleKey ?? null, Object.entries(heading.titleParams ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))]);

/**
 * Deja un recordatorio (bloqueado) como dice `fields`, y pendiente si estaba cancelado. Sin
 * cambios no escribe nada. Cambiar la fecha reinicia los avisos y quita el aplazamiento;
 * cambiar la fecha o el ritmo de la repetición (no su final) vuelve a anclar la serie.
 */
export async function applyFields(tx: TenantDb, current: ReminderRecord, fields: ReminderFields, context: { timeZone: string; now: Date; kind?: string; ref?: EntityRef }): Promise<ReminderRecord> {
  const reopened = current.status === "CANCELLED";
  const dueChanged = !sameDue(dueOf(current), fields.due);
  const reanchor = dueChanged || paceKey(current.recurrence) !== paceKey(fields.recurrence);
  const seriesChanged = reanchor || (current.recurrence?.until ?? null) !== (fields.recurrence?.until ?? null);
  const leadTimesChanged = JSON.stringify(current.leadTimes) !== JSON.stringify(fields.leadTimes);
  const assigneesChanged = sortedKey(current.assigneeMemberIds) !== sortedKey(fields.assigneeMemberIds);
  const refChanged = context.ref !== undefined && (context.ref.moduleId !== current.ref?.moduleId || context.ref.entityType !== current.ref.entityType || context.ref.entityId !== current.ref.entityId);
  const otherChanged = headingKey(current) !== headingKey(fields.heading) || current.notes !== fields.notes || refChanged || (context.kind !== undefined && context.kind !== current.kind);
  if (!reopened && !seriesChanged && !leadTimesChanged && !assigneesChanged && !otherChanged) return current;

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
      ...(dueChanged || reopened || (leadTimesChanged && !owed) ? { noticedUntil: context.now } : {}),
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

/** ¿Se cerró ya en esta serie una ocurrencia con ese vencimiento? */
export async function isClosedInSeries(db: TenantDb, seriesId: string, due: ReminderDue): Promise<boolean> {
  const query = db.selectFrom("core_reminder").select("id").where("seriesId", "=", seriesId).where("status", "in", ["DONE", "SKIPPED"]);
  const row = await (due.dueAt === null ? query.where("dueDate", "=", due.dueDate) : query.where("dueAt", "=", due.dueAt)).limit(1).executeTakeFirst();
  return row !== undefined;
}

/** La ocurrencia pendiente de la serie, si la hay. */
export async function pendingOfSeries(db: TenantDb, seriesId: string | null): Promise<ReminderRecord | null> {
  if (seriesId === null) return null;
  const row = await baseQuery(db).where("seriesId", "=", seriesId).where("status", "=", "PENDING").executeTakeFirst();
  return row ? ((await withAssignees(db, [row]))[0] ?? null) : null;
}

/**
 * Cierra un recordatorio PENDIENTE y bloqueado (hecho u omitido) y, si se repite, crea el
 * siguiente, que hereda su clave de deduplicación: así la clave señala siempre al vivo. El
 * siguiente lleva los mismos asignados; si un día hay turnos, es aquí donde se elige a quién
 * le toca (según su `rotationId`).
 */
export async function closeReminder(
  source: ReminderSource,
  current: ReminderRecord,
  closing: { kind: "complete" | "skip"; on: PlainDate },
  timeZone: string,
): Promise<{ reminder: ReminderRecord; next: ReminderRecord | null }> {
  const { db: tx, now, actor = SYSTEM_ACTOR } = source;
  const { recurrence, anchorDate, seriesId } = current;
  const occurrence =
    recurrence && anchorDate && seriesId ? nextReminderOccurrence({ recurrence, anchorDate, anchorTime: current.anchorTime }, dueOf(current), closing, { timeZone, now }) : null;
  const done = closing.kind === "complete";
  await tx
    .updateTable("core_reminder")
    .set({
      status: done ? "DONE" : "SKIPPED",
      completedAt: now,
      completedOn: done ? closing.on : null,
      completedByMemberId: actor.memberId,
      ...(occurrence ? { dedupeKey: null } : {}),
      updatedAt: now,
    })
    .where("id", "=", current.id)
    .execute();

  let next: ReminderRecord | null = null;
  if (occurrence && seriesId) {
    next = await insertReminder(
      tx,
      {
        heading: current.titleKey === null ? { title: current.title ?? "" } : { titleKey: current.titleKey, titleParams: current.titleParams },
        notes: current.notes,
        due: occurrence.due,
        recurrence,
        leadTimes: current.leadTimes,
        assigneeMemberIds: current.assigneeMemberIds,
      },
      { kind: current.kind, ref: current.ref, dedupeKey: current.dedupeKey, createdByMemberId: current.createdByMemberId, series: { seriesId, anchorDate: occurrence.anchorDate, anchorTime: occurrence.anchorTime } },
      { timeZone, now },
    );
  }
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
    },
    // El de la caducidad de un documento no deja su título en la actividad (puede ser «DNI de Ana»).
    { ref: refOf(current), summaryParams: { title: current.kind === DOCUMENT_EXPIRY_REMINDER_KIND ? { i18n: "core.documents.expiry.activityTitle", params: {} } : titleParam(current) } },
  );
  return { reminder: await reload(tx, current.id), next };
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
    .where("reminderId", "in", (eb) => eb.selectFrom("core_reminder").select("id").where("status", "=", "PENDING"))
    .execute();
}

/**
 * Al reactivar un módulo o reabrir un hogar: lo que tocaba avisar durante la pausa se da por
 * descartado (RF-NUC-86). En la misma transacción que el cambio.
 */
export async function discardMissedNotices(tx: TenantDb, now: Date, moduleId?: string): Promise<void> {
  let query = tx.updateTable("core_reminder").set({ noticedUntil: now, updatedAt: now }).where("status", "=", "PENDING").where("noticedUntil", "<", now);
  if (moduleId !== undefined) query = query.where("refModule", "=", moduleId);
  await query.execute();
}
