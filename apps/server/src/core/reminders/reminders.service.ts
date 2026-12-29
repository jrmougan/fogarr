import type {
  Page,
  Reminder,
  ReminderClosed,
  ReminderCompleteInput,
  ReminderCreateInput,
  ReminderListInput,
  ReminderRemoveOutput,
  ReminderRotationInput,
  ReminderSnoozeInput,
  ReminderUpdateInput,
} from "@fogarr/core/contract";
import { DEFAULT_PAGE_LIMIT } from "@fogarr/core/contract";
import {
  ConflictError,
  ForbiddenError,
  isReminderOverdue,
  isValidCompletionDate,
  MANUAL_REMINDER_KIND,
  MODULE_IDS,
  NotFoundError,
  DoneAtRequiredError, PolicyError,
  reminderDueOn,
  REMINDER_NOTICE_TIME,
  roleAtLeast,
  ValidationError,
  type ReminderDue,
  reminderDueStart,
} from "@fogarr/core/kernel";
import { addToPlainDate, isPlainDate, startOfDayUtc, todayIn, toPlainDate, zonedInstant } from "@fogarr/core/lib/dates";
import { followingAssignee, type RotationEligibility } from "@fogarr/core/lib/rotation";
import { instantFromDb, keysetPage, type TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { readableDocumentIds, readableDocumentsAmong, unreadableEntities } from "@/core/document-access";
import { isSeenBy, loadVisibilityRules, whereRefVisible, type VisibilityRule } from "@/core/entity-visibility";
import { notifyFrom, pathOf } from "@/core/notifications";
import { requirePermission } from "@/core/permissions";
import { completionFormOf, completionPathOf, isSkippable } from "./completion-form";
import { ReminderError } from "./config";
import { assertFuture, type PortOptions } from "./port";
import { assertRotationFields, deleteRotation, eligibilityOf, insertRotation, loadRotation, loadRotations, updateRotation, type RotationFields, type RotationRecord } from "./rotation-store";
import {
  applyFields,
  assertFields,
  baseQuery,
  closeReminder,
  defaultLeadTimes,
  dueOf,
  householdTimezone,
  insertReminder,
  lockReminder,
  lockSeries,
  pendingOfSeries,
  reassignRotationReminders,
  refOf,
  removeMemberFromRotations,
  resolveDue,
  routineJump,
  snoozeReminderRecord,
  titleParam,
  withAssignees,
  type ReminderCloseOrigin,
  type ReminderFields,
  type ReminderRecord,
  type ReminderSource,
} from "./store";

// Recordatorios para las personas (docs/spec/01-nucleo.md, apartado 3.9). Los de un módulo se
// ven, se completan, se omiten y se posponen como los demás, pero se editan desde su entidad.
// Los de un módulo inactivo en el hogar, o al que el miembro no tiene acceso, no existen.

export interface ReminderTextOptions {
  /** Traduce una clave i18n al idioma de la petición. */
  translate: (key: string, params?: Record<string, string | number>) => string;
}

const hiddenModulesOf = (ctx: HouseholdContext) => MODULE_IDS.filter((moduleId) => !ctx.canAccessModule(moduleId));

/** ÚNICO filtro de visibilidad de las lecturas. `rules`: `loadVisibilityRules()`. */
export function visible(ctx: HouseholdContext, rules: readonly VisibilityRule[], db: TenantDb = ctx.db) {
  let query = baseQuery(db).where("status", "<>", "CANCELLED");
  const hidden = hiddenModulesOf(ctx);
  if (hidden.length > 0) query = query.where((eb) => eb.or([eb("refModule", "is", null), eb("refModule", "not in", hidden)]));
  // El de una entidad con permiso de lectura propio (un contrato), solo para quien lo tiene.
  for (const { moduleId, entityType } of unreadableEntities(ctx)) {
    query = query.where((eb) => eb.or([eb("refModule", "is", null), eb("refModule", "<>", moduleId), eb("refType", "<>", entityType)]));
  }
  // El de una entidad que no ve todo el hogar (una lista privada), solo para quien la ve.
  query = query.where((eb) => whereRefVisible(eb, rules, ctx.member.id));
  // El de un documento, solo para quien puede leerlo (RF-NUC-75 d).
  return query.where((eb) =>
    eb.or([eb("refModule", "is", null), eb("refModule", "<>", "core"), eb("refType", "<>", "document"), eb("refId", "in", readableDocumentIds(db, ctx))]),
  );
}

const isDocumentReminder = (record: ReminderRecord) => record.ref?.moduleId === "core" && record.ref.entityType === "document";

/** Lo que se decide sin consultar; quien actúa sobre uno usa `assertVisible`. */
const isVisible = (ctx: HouseholdContext, record: ReminderRecord) =>
  record.status !== "CANCELLED" &&
  (record.ref === null ||
    record.ref.moduleId === "core" ||
    (ctx.canAccessModule(record.ref.moduleId) && !unreadableEntities(ctx).some((entity) => entity.moduleId === record.ref?.moduleId && entity.entityType === record.ref.entityType)));

/** Por debajo de ADMIN, solo los propios o asignados (RF-NUC-84 y apartado 7 de la especificación). */
const ownsOrManages = (ctx: HouseholdContext, record: ReminderRecord) =>
  roleAtLeast(ctx.member.role, "ADMIN") || record.createdByMemberId === ctx.member.id || record.assigneeMemberIds.includes(ctx.member.id);

const isManual = (record: ReminderRecord) => record.kind === MANUAL_REMINDER_KIND;

/** Lo que `toReminder` necesita leído de antemano, de una vez para toda una página. */
interface Presentation {
  rotations: ReadonlyMap<string, { rotation: RotationRecord; eligible: RotationEligibility }>;
  /** Módulos en los que el miembro solo tiene acceso `READ`. */
  readOnlyModules: ReadonlySet<string>;
}

/** ¿Es la rutina o la toma de un módulo (RF-NUC-169 i)? Las de siempre (`KEEP`) no cambian. */
const isModuleRoutine = (record: Pick<ReminderRecord, "ref" | "missedPolicy">) => record.missedPolicy !== "KEEP" && record.ref !== null && record.ref.moduleId !== "core";

async function readOnlyModulesOf(ctx: HouseholdContext, db: TenantDb): Promise<Set<string>> {
  const rows = await db.selectFrom("core_member_module_access").select("moduleId").where("memberId", "=", ctx.member.id).where("access", "=", "READ").execute();
  return new Set(rows.map((row) => row.moduleId));
}

async function prepare(ctx: HouseholdContext, db: TenantDb, records: readonly ReminderRecord[]): Promise<Presentation> {
  const ids = [...new Set(records.map((record) => record.rotationId).filter((id): id is string => id !== null))];
  const rotations = new Map<string, { rotation: RotationRecord; eligible: RotationEligibility }>();
  for (const rotation of await loadRotations(db, { ids })) {
    rotations.set(rotation.id, { rotation, eligible: await eligibilityOf(db, rotation.memberIds, rotation.ref) });
  }
  return { rotations, readOnlyModules: records.some(isModuleRoutine) ? await readOnlyModulesOf(ctx, db) : new Set() };
}

function toReminder(ctx: HouseholdContext, record: ReminderRecord, { translate }: ReminderTextOptions, presentation: Presentation): Reminder {
  const due = dueOf(record);
  const { timezone } = ctx.household;
  const pending = record.status === "PENDING";
  const open = pending || record.status === "UNCONFIRMED";
  const mine = isManual(record) && ownsOrManages(ctx, record);
  const dueOn = reminderDueOn(due, timezone);
  const turn = record.rotationId === null ? undefined : presentation.rotations.get(record.rotationId);
  const form = completionFormOf(record);
  const readOnly = isModuleRoutine(record) && presentation.readOnlyModules.has((record.ref as { moduleId: string }).moduleId);
  return {
    id: record.id,
    ref: record.ref,
    path: pathOf(ctx.householdId, record.ref),
    kind: record.kind,
    title: record.titleKey === null ? (record.title ?? "") : translate(record.titleKey, record.titleParams),
    notes: record.notes,
    dueDate: record.dueDate,
    dueAt: instantFromDb(record.dueAt),
    dueOn,
    recurrence: record.recurrence && {
      unit: record.recurrence.unit,
      every: record.recurrence.every,
      anchor: record.recurrence.anchor,
      until: record.recurrence.until ?? null,
      weekdays: record.recurrence.weekdays && record.recurrence.weekdays.length > 0 ? [...record.recurrence.weekdays] : null,
    },
    leadTimes: record.leadTimes,
    status: record.status,
    overdue: pending && isReminderOverdue(due, timezone, ctx.now),
    snoozedUntil: pending && record.snoozedUntil && record.snoozedUntil > ctx.now ? record.snoozedUntil.toISOString() : null,
    assigneeMemberIds: record.assigneeMemberIds,
    createdByMemberId: record.createdByMemberId,
    completedAt: instantFromDb(record.completedAt),
    completedByMemberId: record.completedByMemberId,
    completedOn: record.completedOn,
    rotation: turn
      ? {
          id: turn.rotation.id,
          mode: turn.rotation.mode,
          memberIds: [...turn.rotation.memberIds],
          anchorDate: turn.rotation.anchorDate,
          currentMemberId: turn.rotation.mode === "OCCURRENCE" ? turn.rotation.currentMemberId : null,
          nextMemberId: followingAssignee(turn.rotation, dueOn, turn.eligible),
        }
      : null,
    missedPolicy: record.missedPolicy,
    showInCalendar: record.showInCalendar,
    overdueNotifyMinutes: record.overdueNotifyMinutes,
    canComplete: open && ctx.can("core.reminder.complete") && !readOnly,
    canSkip: isSkippable(record),
    completionForm: form ? { path: open ? completionPathOf(ctx, form, record) : null } : null,
    canUpdate: pending && mine && ctx.can("core.reminder.update"),
    canDelete: mine && ctx.can("core.reminder.delete"),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/** Los recordatorios tal como los sirve la API, leyendo sus turnos y accesos de una vez. */
export async function present(ctx: HouseholdContext, records: readonly ReminderRecord[], options: ReminderTextOptions, db: TenantDb = ctx.db): Promise<Reminder[]> {
  const presentation = await prepare(ctx, db, records);
  return records.map((record) => toReminder(ctx, record, options, presentation));
}

const presentOne = async (ctx: HouseholdContext, record: ReminderRecord, options: ReminderTextOptions, db?: TenantDb): Promise<Reminder> =>
  (await present(ctx, [record], options, db))[0] as Reminder;

const CURSOR = /^(-?\d{1,16})_([A-Za-z0-9]{1,64})$/;

/**
 * `contract.core.reminders.list`. Con el hogar archivado están en pausa: no aparecen
 * (RF-NUC-86). Los pendientes salen por vencimiento, que son dos columnas (día o instante) y
 * se ordenan juntas en la zona del hogar: se leen todos (decenas) y la página se corta aquí.
 */
export async function listReminders(ctx: HouseholdContext, input: ReminderListInput, options: ReminderTextOptions): Promise<Page<Reminder>> {
  requirePermission(ctx, "core.calendar.read");
  if (ctx.household.status === "ARCHIVED") return { items: [], nextCursor: null };
  const { timezone } = ctx.household;
  const status = input.status ?? "PENDING";

  let query = visible(ctx, await loadVisibilityRules()).where("status", "in", status === "CLOSED" ? ["DONE", "SKIPPED"] : [status]);
  // «Próximamente»: solo lo que sale en el calendario (RF-NUC-169 d).
  if (input.inCalendar === true) query = query.where("showInCalendar", "=", true);
  const { from, to, refModule, refType, refId, assignee } = input;
  if (from !== undefined) query = query.where((eb) => eb.or([eb("dueDate", ">=", from), eb("dueAt", ">=", startOfDayUtc(from, timezone))]));
  if (to !== undefined) query = query.where((eb) => eb.or([eb("dueDate", "<=", to), eb("dueAt", "<", startOfDayUtc(addToPlainDate(to, { days: 1 }), timezone))]));
  if (refModule !== undefined) query = query.where("refModule", "=", refModule);
  if (refType !== undefined) query = query.where("refType", "=", refType);
  if (refId !== undefined) query = query.where("refId", "=", refId);
  if (assignee !== undefined) query = query.where("id", "in", (eb) => eb.selectFrom("core_reminder_assignee").select("reminderId").where("memberId", "=", assignee));

  const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
  if (status === "UNCONFIRMED") {
    // Tomas sin confirmar (RF-NUC-169 k): de la más antigua a la más reciente. Tienen siempre hora.
    const rows = await keysetPage(query, {
      table: "core_reminder",
      orderBy: [
        { column: "dueAt", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
      query: input,
    }).execute();
    const page = await withAssignees(ctx.db, rows.slice(0, limit));
    return { items: await present(ctx, page, options), nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
  }
  if (status !== "PENDING") {
    const rows = await keysetPage(query, {
      table: "core_reminder",
      orderBy: [
        // Cerrado implica `completedAt` (restricción de la tabla).
        { column: "completedAt", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      query: input,
    }).execute();
    const page = await withAssignees(ctx.db, rows.slice(0, limit));
    return { items: await present(ctx, page, options), nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
  }

  const rows = await query.execute();
  const sorted = rows
    .map((row) => ({ row, at: (row.dueAt ?? startOfDayUtc(row.dueDate as string, timezone)).getTime() }))
    .sort((a, b) => a.at - b.at || (a.row.id < b.row.id ? -1 : 1));
  let rest = sorted;
  if (input.cursor !== undefined) {
    const match = CURSOR.exec(input.cursor);
    if (!match) throw new ValidationError("Cursor no válido", { field: "cursor" });
    const at = Number(match[1]);
    const id = match[2] as string;
    rest = sorted.filter((item) => item.at > at || (item.at === at && item.row.id > id));
  }
  const page = rest.slice(0, limit);
  const last = page.at(-1);
  const records = await withAssignees(ctx.db, page.map((item) => item.row));
  return { items: await present(ctx, records, options), nextCursor: rest.length > limit && last ? `${last.at}_${last.row.id}` : null };
}

/** `contract.core.reminders.get`. Como en la lista, con el hogar archivado no hay ninguno. */
export async function getReminder(ctx: HouseholdContext, reminderId: string, options: ReminderTextOptions): Promise<Reminder> {
  requirePermission(ctx, "core.calendar.read");
  const row = ctx.household.status === "ARCHIVED" ? undefined : await visible(ctx, await loadVisibilityRules()).where("id", "=", reminderId).executeTakeFirst();
  const [record] = row ? await withAssignees(ctx.db, [row]) : [];
  if (!record) throw notFound();
  return presentOne(ctx, record, options);
}

const notFound = () => new NotFoundError("Recordatorio no encontrado");
const notPending = () => new PolicyError("REMINDER_NOT_PENDING", "El recordatorio ya no está pendiente");

/** La misma regla que `visible`, sobre una fila ya leída: si el miembro no lo ve, 404. */
async function assertVisible(ctx: HouseholdContext, db: TenantDb, record: ReminderRecord | null): Promise<ReminderRecord> {
  if (!record || !isVisible(ctx, record)) throw notFound();
  // El de un documento, solo quien puede leerlo (RF-NUC-75 d).
  if (record.ref && isDocumentReminder(record) && (await readableDocumentsAmong(db, ctx, [record.ref.entityId])).size === 0) throw notFound();
  if (!(await isSeenBy(db, record.ref, ctx.member.id))) throw notFound();
  return record;
}

/** Bloquea uno que el miembro ve; si no existe, es de otro hogar o está cancelado, 404. */
async function lockVisible(ctx: HouseholdContext, tx: TenantDb, reminderId: string): Promise<ReminderRecord> {
  const record = await lockReminder(tx, { id: reminderId });
  return assertVisible(ctx, tx, record);
}

/** Bloquea uno manual que el miembro puede cambiar con `permission`. */
async function lockManual(ctx: HouseholdContext, tx: TenantDb, reminderId: string, permission: string): Promise<ReminderRecord> {
  const record = await lockVisible(ctx, tx, reminderId);
  if (!isManual(record)) throw new PolicyError("REMINDER_NOT_MANUAL", "Este recordatorio se gestiona desde su módulo");
  if (!ownsOrManages(ctx, record)) throw new ForbiddenError("Solo puedes cambiar los recordatorios tuyos o asignados a ti", { permission });
  return record;
}

const optionalInstant = (value: string | undefined) => (value === undefined ? undefined : new Date(value));

/** El turno de un recordatorio manual, ya validado; `DAY` y `WEEK` parten por defecto del día del vencimiento. */
async function rotationFieldsOf(tx: TenantDb, input: ReminderRotationInput, due: ReminderDue, timeZone: string): Promise<RotationFields> {
  const fields: RotationFields = {
    mode: input.mode,
    memberIds: input.memberIds,
    anchorDate: input.anchorDate ?? (input.mode === "OCCURRENCE" ? null : reminderDueOn(due, timeZone)),
  };
  await assertRotationFields(tx, fields);
  return fields;
}

/** El turno de un manual solo se ofrece si se repite, y sin asignados fijos (RF-NUC-168 h; 422). */
function assertRotationAllowed(fields: Pick<ReminderFields, "recurrence" | "assigneeMemberIds">): void {
  if (fields.recurrence === null) throw new ValidationError("Por turnos solo si se repite", { field: "rotation" });
  if (fields.assigneeMemberIds.length > 0) throw new ValidationError("Por turnos o con asignados fijos, no las dos cosas", { field: "assigneeMemberIds" });
}

/**
 * Crea un recordatorio manual (RF-NUC-84). Con `options.id` (el que MCP deriva de su
 * `idempotencyKey`), repetir el alta devuelve el que ya se creó en vez de otro igual. Con
 * `rotation`, por turnos (RF-NUC-168 h): el turno es suyo (sin entidad).
 */
export async function createReminder(ctx: HouseholdContext, input: ReminderCreateInput, options: ReminderTextOptions & { id?: string | undefined }): Promise<Reminder> {
  requirePermission(ctx, "core.reminder.create");
  const context = { timeZone: ctx.household.timezone, now: ctx.now };
  return ctx.db.transaction(async (tx) => {
    // Con turno, el hogar antes de comprobar a sus miembros: si uno está saliendo, ya no vale (422).
    if (input.rotation) await lockSeries(tx);
    if (options.id !== undefined) {
      const existing = await lockReminder(tx, { id: options.id });
      if (existing) {
        if (existing.createdByMemberId !== ctx.member.id || existing.title !== input.title) throw new ConflictError("Ese identificador ya está en uso");
        return presentOne(ctx, existing, options, tx);
      }
    }
    const fields: ReminderFields = {
      heading: { title: input.title },
      notes: input.notes || null,
      due: resolveDue({ dueDate: input.dueDate, dueAt: optionalInstant(input.dueAt) }),
      recurrence: input.recurrence ?? null,
      leadTimes: input.leadTimes ?? defaultLeadTimes(),
      assigneeMemberIds: input.assigneeMemberIds ?? [],
      missedPolicy: input.missedPolicy,
      showInCalendar: input.showInCalendar,
      overdueNotifyMinutes: input.overdueNotifyMinutes ?? null,
    };
    if (input.rotation) {
      assertRotationAllowed(fields);
      const rotation = await insertRotation(tx, await rotationFieldsOf(tx, input.rotation, fields.due, context.timeZone), { ref: null, createdByMemberId: ctx.member.id }, ctx.now);
      fields.rotationId = rotation.id;
    }
    await assertFields(tx, fields, context.timeZone);
    const record = await insertReminder(tx, fields, { kind: MANUAL_REMINDER_KIND, ref: null, dedupeKey: null, createdByMemberId: ctx.member.id }, context, options.id);
    return presentOne(ctx, record, options, tx);
  });
}

/**
 * Edita uno manual y pendiente. Lo que no llega no cambia. `rotation`: un objeto crea o cambia
 * el turno (y reasigna lo pendiente); `null` lo quita y deja como asignado fijo a quien le
 * tocaba (o los `assigneeMemberIds` que lleguen). El turno se borra si ya no lo usa nadie.
 */
export async function updateReminder(ctx: HouseholdContext, input: ReminderUpdateInput & { reminderId: string }, options: ReminderTextOptions): Promise<Reminder> {
  requirePermission(ctx, "core.reminder.update");
  const context = { timeZone: ctx.household.timezone, now: ctx.now };
  return ctx.db.transaction(async (tx) => {
    // El mismo orden que cerrar una ocurrencia (`lockSeries` → filas), también sin tocar el turno:
    // con él, cambiar la fecha reasigna, y se cruzaría con la baja de un miembro.
    await lockSeries(tx);
    const current = await lockManual(ctx, tx, input.reminderId, "core.reminder.update");
    if (current.status !== "PENDING") throw notPending();
    const removing = input.rotation === null && current.rotationId !== null;
    const turned = input.rotation === undefined ? current.rotationId !== null : input.rotation !== null;
    const fields: ReminderFields = {
      heading: { title: input.title ?? current.title ?? "" },
      notes: input.notes === undefined ? current.notes : input.notes || null,
      due: input.dueDate === undefined && input.dueAt === undefined ? dueOf(current) : resolveDue({ dueDate: input.dueDate, dueAt: optionalInstant(input.dueAt) }),
      recurrence: input.recurrence === undefined ? current.recurrence : input.recurrence,
      leadTimes: input.leadTimes ?? current.leadTimes,
      // Con turno, nadie fijo; al quitarlo, quien lo tenía.
      assigneeMemberIds: input.assigneeMemberIds ?? (turned ? [] : current.assigneeMemberIds),
      rotationId: input.rotation === undefined ? current.rotationId : null,
      missedPolicy: input.missedPolicy ?? current.missedPolicy,
      showInCalendar: input.showInCalendar ?? current.showInCalendar,
      overdueNotifyMinutes: input.overdueNotifyMinutes === undefined ? current.overdueNotifyMinutes : input.overdueNotifyMinutes,
    };
    if (turned) assertRotationAllowed(fields);
    let rotation: RotationRecord | null = null;
    if (input.rotation) {
      const wanted = await rotationFieldsOf(tx, input.rotation, fields.due, context.timeZone);
      const existing = current.rotationId === null ? null : await loadRotation(tx, current.rotationId, { forUpdate: true });
      rotation = existing ? await updateRotation(tx, existing, wanted, ctx.now) : await insertRotation(tx, wanted, { ref: null, createdByMemberId: ctx.member.id }, ctx.now);
      fields.rotationId = rotation.id;
    }
    await assertFields(tx, fields, context.timeZone);
    let record = await applyFields(tx, current, fields, context);
    if (rotation) {
      // Las demás pendientes del mismo turno (si las hay) también cambian de asignado.
      await reassignRotationReminders(tx, rotation, context.timeZone);
      record = (await lockReminder(tx, { id: record.id })) ?? record;
    }
    if (removing && current.rotationId !== null) {
      const used = await tx.selectFrom("core_reminder").select("id").where("rotationId", "=", current.rotationId).limit(1).executeTakeFirst();
      if (!used) await deleteRotation(tx, current.rotationId);
    }
    return presentOne(ctx, record, options, tx);
  });
}

/** Borra uno manual, pendiente o no. Si se repite, al borrar el pendiente la serie termina. */
export async function removeReminder(ctx: HouseholdContext, reminderId: string): Promise<ReminderRemoveOutput> {
  requirePermission(ctx, "core.reminder.delete");
  await ctx.db.transaction(async (tx) => {
    // Borrar arrastra a los asignados: sin este orden se cruza con la baja de uno de ellos, que
    // primero los quita y después bloquea lo pendiente de sus turnos.
    await lockSeries(tx);
    const current = await lockManual(ctx, tx, reminderId, "core.reminder.delete");
    await tx.deleteFrom("core_reminder").where("id", "=", current.id).execute();
  });
  return { id: reminderId, removed: true };
}

type Closed = { reminder: ReminderRecord; next: ReminderRecord | null };

/** Cómo se cierra: quién (para el evento) y qué comprobar sobre la fila ya bloqueada. */
interface CloseCall {
  kind: "complete" | "skip";
  completedOn?: string | undefined;
  /** Cuándo se dio de verdad una TOMA; sin él, ahora o, si estaba sin confirmar, a su hora prevista. */
  doneAt?: Date | undefined;
  /** Con ella, hay que decir `doneAt`: quien llama no puede enseñar la hora prevista (MCP). */
  asksDoneAt?: boolean | undefined;
  origin?: ReminderCloseOrigin | undefined;
  /** Zona del hogar, si ya se conoce. */
  timeZone?: string | undefined;
  /** Sobre la fila bloqueada: 404 si no se ve, 403 si no se puede marcar. */
  check: (tx: TenantDb, record: ReminderRecord | null) => Promise<ReminderRecord>;
  /** Aún abierto: 409 si solo lo cierra un registro de su módulo o no se puede omitir (RF-NUC-175). */
  beforeClose?: ((record: ReminderRecord) => void) | undefined;
}

/** Margen entre el reloj de un dispositivo y el del servidor. */
const CLOCK_SKEW_MS = 5 * 60_000;
/** Una toma se da, como mucho, un día antes de su hora. */
const MAX_EARLY_MS = 24 * 3_600_000;

/** Cuándo se dio una toma: la hora que se diga o, sin decirla, la prevista (RF-NUC-169 j). La que dice un módulo ya la ha comprobado él. */
function doneAtOf(current: ReminderRecord, call: CloseCall, now: Date): Date {
  const dueAt = current.dueAt ?? now;
  if (call.doneAt === undefined) {
    if (call.asksDoneAt) throw new DoneAtRequiredError("Nadie la marcó a su hora: hay que decir cuándo se hizo", { field: "doneAt", dueAt: dueAt.toISOString() });
    return dueAt;
  }
  if (call.origin === "MODULE") return call.doneAt;
  if (call.doneAt.getTime() > now.getTime() + CLOCK_SKEW_MS) throw new ValidationError("La hora no puede ser posterior a la de ahora", { field: "doneAt" });
  if (call.doneAt.getTime() < dueAt.getTime() - MAX_EARLY_MS) throw new ValidationError("Es más de un día antes de su hora", { field: "doneAt" });
  return call.doneAt.getTime() > now.getTime() ? now : call.doneAt;
}

/**
 * ÚNICO camino para completar u omitir (personas, módulos y trabajos). Es de INTENCIÓN: completar
 * uno ya hecho devuelve lo mismo, sin crear otro siguiente. Uno pendiente se cierra y, si se
 * repite, crea el siguiente (y mueve el turno); una toma sin confirmar se cierra sola, sin
 * siguiente ni turno (RF-NUC-169 j). `completedOn` es el día en que se hizo (por defecto, hoy en
 * la zona del hogar); «mañana», que solo puede venir de un dispositivo en otra zona, es hoy.
 */
async function closeIn(db: TenantDb, source: Omit<ReminderSource, "db">, reminderId: string, call: CloseCall): Promise<Closed> {
  return db.transaction(async (tx) => {
    await lockSeries(tx);
    const timeZone = call.timeZone ?? (await householdTimezone(tx));
    const today = todayIn(timeZone, source.now);
    const completedOn = call.completedOn ?? today;
    if (!isValidCompletionDate(completedOn, today)) throw new ValidationError("No se puede dar por hecho en una fecha futura", { field: "completedOn" });
    const current = await call.check(tx, await lockReminder(tx, { id: reminderId }));
    if (call.kind === "complete" && current.status === "DONE") return { reminder: current, next: await pendingOfSeries(tx, current.seriesId) };
    if (current.status !== "PENDING" && current.status !== "UNCONFIRMED") throw notPending();
    call.beforeClose?.(current);
    // Solo una toma lleva hora: callarlo en las demás guardaría algo distinto de lo dicho.
    if (call.doneAt !== undefined && current.missedPolicy !== "CONFIRM") throw new ValidationError("Solo una toma lleva la hora a la que se hizo: usa completedOn", { field: "doneAt" });
    if (call.kind === "complete" && (current.status === "UNCONFIRMED" || call.doneAt !== undefined)) {
      const doneAt = doneAtOf(current, call, source.now);
      return closeReminder({ ...source, db: tx }, current, { kind: "complete", on: toPlainDate(doneAt, timeZone), at: doneAt }, timeZone, { origin: call.origin });
    }
    const on = call.kind === "skip" ? today : completedOn > today ? today : completedOn;
    // Una rutina marcada tarde, cuando ya empezó la siguiente: la siguiente es esa (la vigente),
    // como si la hubiera omitido el trabajo, y no la de mañana (RF-NUC-169 c).
    const jump = current.status === "PENDING" && current.missedPolicy === "SKIP" ? routineJump(current, timeZone, source.now) : null;
    return closeReminder({ ...source, db: tx }, current, { kind: call.kind, on }, timeZone, {
      origin: call.origin,
      ...(jump ? { next: { occurrence: jump.occurrence, noticedSince: reminderDueStart(jump.previous, timeZone) } } : {}),
    });
  });
}

/**
 * RF-NUC-169 i: marcar desde el núcleo la rutina o la toma de un módulo exige escribir en él; con
 * acceso `READ`, 403. Los recordatorios de siempre (`KEEP`) no cambian.
 */
async function assertCanMark(ctx: HouseholdContext, db: TenantDb, record: ReminderRecord): Promise<void> {
  if (!isModuleRoutine(record)) return;
  if ((await readOnlyModulesOf(ctx, db)).has((record.ref as { moduleId: string }).moduleId)) {
    throw new ForbiddenError("Con acceso de solo lectura al módulo no puedes marcarlo", { permission: "core.reminder.complete" });
  }
}

/** Comprobación de quien cierra con contexto: lo ve (si no, 404) y, desde el núcleo, puede marcarlo. */
const checkFor =
  (ctx: HouseholdContext, fromCore: boolean) =>
  async (tx: TenantDb, record: ReminderRecord | null): Promise<ReminderRecord> => {
    const seen = await assertVisible(ctx, tx, record);
    if (fromCore) await assertCanMark(ctx, tx, seen);
    return seen;
  };

/** RF-NUC-175: se queda como estaba y el error dice qué hacer, también a un cliente que no conozca el código. */
function assertCompletable(ctx: HouseholdContext, record: ReminderRecord): void {
  const form = completionFormOf(record);
  if (!form) return;
  throw new PolicyError("REMINDER_NEEDS_RECORD", "Este recordatorio no se marca sin más: se cierra solo al registrar lo que se hizo. Sigue pendiente; regístralo desde su ficha en la web de fogarr", {
    path: completionPathOf(ctx, form, record),
  });
}

/** RF-NUC-175 e: lo que recuerda seguiría pendiente en su ficha sin que nadie volviera a avisar. */
function assertSkippable(ctx: HouseholdContext, record: ReminderRecord): void {
  if (isSkippable(record)) return;
  throw new PolicyError("REMINDER_NOT_SKIPPABLE", "No se puede omitir: seguiría pendiente y nadie volvería a avisar. Posponlo o, si ya no hace falta, cámbialo en su ficha", {
    path: pathOf(ctx.householdId, record.ref),
  });
}

interface MarkOptions extends PortOptions {
  /** Por las rutas del núcleo (API y MCP): `origin: "USER"` y la regla de RF-NUC-169 i. */
  fromCore?: boolean | undefined;
}

/**
 * Completa un recordatorio (RF-NUC-83), también una toma sin confirmar. Es de INTENCIÓN: completar
 * uno ya hecho devuelve lo mismo, sin crear otro siguiente. Desde el núcleo, el que solo cierra un registro de su
 * módulo responde 409 `REMINDER_NEEDS_RECORD` y sigue pendiente (RF-NUC-175).
 */
export async function complete(ctx: HouseholdContext, reminderId: string, options: MarkOptions & { completedOn?: string | undefined; doneAt?: Date | undefined; asksDoneAt?: boolean | undefined } = {}): Promise<Closed> {
  requirePermission(ctx, "core.reminder.complete");
  return closeIn(options.tx ?? ctx.db, actorOf(ctx), reminderId, {
    kind: "complete",
    completedOn: options.completedOn,
    doneAt: options.doneAt,
    asksDoneAt: options.asksDoneAt,
    timeZone: ctx.household.timezone,
    beforeClose: options.fromCore ? (record) => assertCompletable(ctx, record) : undefined,
    origin: options.fromCore ? "USER" : "MODULE",
    check: checkFor(ctx, options.fromCore === true),
  });
}

const actorOf = (ctx: HouseholdContext) => ({ householdId: ctx.householdId, now: ctx.now, actor: { kind: ctx.actor.kind, memberId: ctx.member.id } });

/**
 * Omite la ocurrencia: queda en el historial y, si se repite, se crea la siguiente. Una sin confirmar, sola.
 * Desde el núcleo, la que dejaría algo pendiente sin avisar responde 409 `REMINDER_NOT_SKIPPABLE` (RF-NUC-175 e).
 */
export async function skip(ctx: HouseholdContext, reminderId: string, options: MarkOptions = {}): Promise<Closed> {
  requirePermission(ctx, "core.reminder.complete");
  return closeIn(options.tx ?? ctx.db, actorOf(ctx), reminderId, {
    kind: "skip",
    timeZone: ctx.household.timezone,
    beforeClose: options.fromCore ? (record) => assertSkippable(ctx, record) : undefined,
    origin: options.fromCore ? "USER" : "MODULE",
    check: checkFor(ctx, options.fromCore === true),
  });
}

/** Sin contexto de hogar, para que un módulo cierre desde un trabajo o un suscriptor (`origin: "MODULE"`). */
const checkFromModule = async (_tx: TenantDb, record: ReminderRecord | null): Promise<ReminderRecord> => {
  if (!record || record.status === "CANCELLED") throw notFound();
  if (record.ref === null || record.ref.moduleId === "core") throw new ReminderError("completeFrom y skipFrom: solo los recordatorios de un módulo");
  return record;
};

/** Como `complete`, sin contexto de hogar (RF-NUC-169 h). Lo que cierra lleva `origin: "MODULE"`. */
export async function completeFrom(source: ReminderSource, reminderId: string, options: { completedOn?: string | undefined; doneAt?: Date | undefined } = {}): Promise<Closed> {
  const { db, ...rest } = source;
  return closeIn(db, rest, reminderId, { kind: "complete", completedOn: options.completedOn, doneAt: options.doneAt, origin: "MODULE", check: checkFromModule });
}

/** Como `skip`, sin contexto de hogar. Lo que cierra lleva `origin: "MODULE"`. */
export async function skipFrom(source: ReminderSource, reminderId: string): Promise<Closed> {
  const { db, ...rest } = source;
  return closeIn(db, rest, reminderId, { kind: "skip", origin: "MODULE", check: checkFromModule });
}

/** Pospone los avisos: ninguno hasta `until`, y ese día uno. No cambia el vencimiento. Una sin confirmar, 409. */
export async function snooze(ctx: HouseholdContext, reminderId: string, until: Date, options: MarkOptions = {}): Promise<ReminderRecord> {
  requirePermission(ctx, "core.reminder.complete");
  assertFuture(until, ctx.now);
  return (options.tx ?? ctx.db).transaction(async (tx) => {
    const current = await checkFor(ctx, options.fromCore === true)(tx, await lockReminder(tx, { id: reminderId }));
    if (current.status !== "PENDING") throw notPending();
    return snoozeReminderRecord(tx, current, until, ctx.now);
  });
}

async function toClosed(ctx: HouseholdContext, { reminder, next }: Closed, options: ReminderTextOptions): Promise<ReminderClosed> {
  const [shown, following] = await present(ctx, next ? [reminder, next] : [reminder], options);
  return { reminder: shown as Reminder, next: following ?? null };
}

export async function completeReminder(ctx: HouseholdContext, input: ReminderCompleteInput & { reminderId: string }, options: ReminderTextOptions & { asksDoneAt?: boolean | undefined }): Promise<ReminderClosed> {
  const { completedOn, doneAt } = input;
  return toClosed(ctx, await complete(ctx, input.reminderId, { completedOn, doneAt: optionalInstant(doneAt), asksDoneAt: options.asksDoneAt, fromCore: true }), options);
}

export async function skipReminder(ctx: HouseholdContext, reminderId: string, options: ReminderTextOptions): Promise<ReminderClosed> {
  return toClosed(ctx, await skip(ctx, reminderId, { fromCore: true }), options);
}

export async function snoozeReminder(ctx: HouseholdContext, input: ReminderSnoozeInput & { reminderId: string }, options: ReminderTextOptions): Promise<Reminder> {
  const until = isPlainDate(input.until) ? zonedInstant(input.until, REMINDER_NOTICE_TIME, ctx.household.timezone) : new Date(input.until);
  return presentOne(ctx, await snooze(ctx, input.reminderId, until, { fromCore: true }), options);
}

// ---------------------------------------------------------------------------------------
// Baja de un miembro (RF-NUC-168 g)

/**
 * Saca a quien causa baja de todos los turnos: si era su turno, pasa al siguiente, y lo
 * pendiente se reasigna. Si un recordatorio se queda sin nadie, avisa a `OWNER` y `ADMIN` una vez
 * por recordatorio, solo dentro de fogarr (`core.rotation.empty`). En la transacción de la baja,
 * DESPUÉS de dejar al miembro fuera de `ACTIVE`, con la fila del hogar ya bloqueada.
 */
export async function leaveRotations(db: TenantDb, memberId: string, context: { now: Date; actorMemberId: string | null }): Promise<void> {
  const orphaned = await removeMemberFromRotations(db, memberId, context.now);
  if (orphaned.length === 0) return;
  const admins = await db.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").where("role", "in", ["OWNER", "ADMIN"]).execute();
  for (const record of orphaned) {
    await notifyFrom(
      { householdId: db.householdId, db, actorMemberId: context.actorMemberId, now: context.now },
      {
        type: "core.rotation.empty",
        recipients: admins.map((admin) => admin.id),
        titleKey: "core.notifications.rotationEmpty.title",
        bodyKey: "core.notifications.rotationEmpty.body",
        params: { title: titleParam(record) },
        ref: refOf(record),
        dedupeKey: `rotation-empty:${record.id}`,
        push: false,
      },
    );
  }
}
