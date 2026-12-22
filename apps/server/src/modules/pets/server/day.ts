import { dosesOn } from "@fogarr/module-pets/domain/medication-schedule";
import { careSlotsOn } from "@fogarr/module-pets/domain/care-schedule";
import type { TodayItem, UnconfirmedDose } from "@fogarr/module-pets/domain/types";
import { addToPlainDate, startOfDayUtc, toPlainTime, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { assigneeFor } from "@fogarr/core/lib/rotation";
import type { TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { eligibilityOf, loadRotations } from "@/core/reminders";
import { canUndoLog, carersOf, isCurrent, petQuery, todayOf, type PetRow } from "./common";
import { doseReminders, medicationQuery, type MedicationRow } from "./dose-reminders";
import { REMINDER } from "./reminder-keys";
import { careTaskQuery, careTaskRef, fixedAssignees, routineReminders } from "./routine-reminders";

// «Hoy» (RF-MAS-102 y RF-MAS-46): lo de un día, marcado o no. Lo pendiente sale de los recordatorios (y, lo
// que aún no ha llegado, de la pauta): así no aparece como sin marcar una hora anterior al alta, a un cambio
// de la pauta o de un rato en pausa, que nadie tenía que marcar. Una lectura por tabla, sea cual sea el
// número de mascotas.

const NO_LOG = { log: null } as const;
const byClock = (a: TodayItem, b: TodayItem): number => a.time.localeCompare(b.time) || (a.scheduledAt ?? "").localeCompare(b.scheduledAt ?? "") || a.id.localeCompare(b.id);

/** Por hora y, antes, las tomas que siguen pendientes de días anteriores, de la más antigua a la más reciente. */
export function sortItems(items: TodayItem[], date: PlainDate, timeZone: string): TodayItem[] {
  const dayStart = startOfDayUtc(date, timeZone).getTime();
  const earlier = (item: TodayItem): number => (item.scheduledAt === null ? dayStart : Math.min(Date.parse(item.scheduledAt), dayStart));
  return items.sort((a, b) => earlier(a) - earlier(b) || byClock(a, b));
}

const range = (date: PlainDate, timeZone: string): [Date, Date] => [startOfDayUtc(date, timeZone), startOfDayUtc(addToPlainDate(date, { days: 1 }), timeZone)];

interface Scope {
  date: PlainDate;
  petId?: string | undefined;
  medicationId?: string | undefined;
}

/**
 * Las tomas de un día, sin las que están sin confirmar (van aparte, sea cual sea su día). Las de HOY llevan
 * también las de días anteriores que siguen esperando a que alguien las marque (la de anoche, por la mañana):
 * hasta que se cumple su margen no están sin confirmar, y sin esto no se verían en ningún sitio.
 */
export async function dosesOfDay(ctx: HouseholdContext, { date, petId, medicationId }: Scope, pets: ReadonlyMap<string, PetRow>): Promise<TodayItem[]> {
  const { db, now } = ctx;
  const { timezone } = ctx.household;
  const [from, to] = range(date, timezone);
  let logs = db.selectFrom("pets_medication_dose").selectAll();
  if (medicationId !== undefined) logs = logs.where("medicationId", "=", medicationId);
  if (petId !== undefined) logs = logs.where("petId", "=", petId);
  const rows = await logs
    .where((eb) =>
      eb.or([
        eb.and([eb("scheduledAt", ">=", from), eb("scheduledAt", "<", to)]),
        eb.and([eb("scheduledAt", "is", null), eb("loggedAt", ">=", from), eb("loggedAt", "<", to)]),
      ]),
    )
    .orderBy("id")
    .execute();
  let waiting = db.selectFrom("core_reminder").select("refId").where("refModule", "=", "pets").where("refType", "=", "medication").where("kind", "=", REMINDER.dose).where("status", "=", "PENDING").where("dueAt", "<", from);
  if (medicationId !== undefined) waiting = waiting.where("refId", "=", medicationId);
  const isToday = date === todayOf(ctx);
  const overdueIn = isToday ? (await waiting.execute()).flatMap((row) => row.refId ?? []) : [];
  // De estas se miran todas, también las terminadas hace días: su última toma puede tener una semana de margen.
  const shownIn = [...new Set([...rows.map((row) => row.medicationId), ...overdueIn])];

  let wanted = medicationQuery(db).where((eb) => eb.or([eb("status", "in", ["ACTIVE", "COMPLETED"]), ...(shownIn.length > 0 ? [eb("id", "in", shownIn)] : [])]));
  if (medicationId !== undefined) wanted = wanted.where("id", "=", medicationId);
  if (petId !== undefined) wanted = wanted.where("petId", "=", petId);
  // De una terminada solo puede quedar su última toma, recién llegada: no hace falta mirar las antiguas.
  const recent = addToPlainDate(date, { days: -1 });
  const medications = (await wanted.where((eb) => eb.or([eb("status", "<>", "COMPLETED"), eb("endDate", ">=", recent), ...(shownIn.length > 0 ? [eb("id", "in", shownIn)] : [])])).orderBy("id").execute()).filter((row) => pets.has(row.petId));
  const reminders = await doseReminders(db, medications.map((row) => row.id)).where("dueAt", "<", to).where((eb) => eb.or([eb("dueAt", ">=", from), ...(isToday ? [eb("status", "=", "PENDING")] : [])])).execute();
  const carerIds = [...new Set([...pets.values()].flatMap(carersOf))];
  const activeCarers = new Set(carerIds.length === 0 ? [] : (await db.selectFrom("core_member").select("id").where("id", "in", carerIds).where("status", "=", "ACTIVE").execute()).map((row) => row.id));

  const items: TodayItem[] = [];
  const itemOf = (medication: MedicationRow, at: Date, scheduled: boolean, id: string): Omit<TodayItem, "status" | "log"> => ({
    id,
    kind: "DOSE",
    petId: medication.petId,
    petName: pets.get(medication.petId)?.name ?? null,
    title: medication.name,
    detail: medication.dose,
    careKind: null,
    medicationId: medication.id,
    careTaskId: null,
    time: toPlainTime(at, timezone),
    scheduledAt: scheduled ? at.toISOString() : null,
    assigneeMemberIds: carersOf(pets.get(medication.petId) as PetRow).filter((id) => activeCarers.has(id)),
  });
  for (const medication of medications) {
    const own = rows.filter((row) => row.medicationId === medication.id);
    const doseId = (at: Date) => `dose:${medication.id}:${at.toISOString()}`;
    for (const row of own) {
      const at = row.scheduledAt ?? row.loggedAt;
      items.push({
        ...itemOf(medication, at, row.scheduledAt !== null, row.scheduledAt === null ? `extra:${row.id}` : doseId(at)),
        status: row.status === "GIVEN" ? "DONE" : "SKIPPED",
        log: { id: row.id, loggedAt: row.loggedAt.toISOString(), loggedByMemberId: row.loggedByMemberId, notes: row.notes, canUndo: canUndoLog(ctx, "pets.medication.logDose", row.loggedByMemberId) },
      });
    }
    const seen = new Set(own.map((row) => row.scheduledAt?.getTime()));
    for (const { dueAt, status } of reminders.filter((row) => row.refId === medication.id)) {
      if (dueAt === null || seen.has(dueAt.getTime())) continue;
      seen.add(dueAt.getTime());
      if (status === "UNCONFIRMED") continue;
      // Hecha u omitida desde los recordatorios y aún sin su fila: la deja el evento, enseguida.
      const shown = status === "DONE" ? "DONE" : status === "SKIPPED" ? "SKIPPED" : dueAt.getTime() > now.getTime() ? "PENDING" : "LATE";
      items.push({ ...itemOf(medication, dueAt, true, doseId(dueAt)), status: shown, ...NO_LOG });
    }
    if (medication.status !== "ACTIVE" || !isCurrent(pets.get(medication.petId) as PetRow)) continue;
    for (const at of dosesOn(medication, date, timezone)) {
      if (at.getTime() > now.getTime() && !seen.has(at.getTime())) items.push({ ...itemOf(medication, at, true, doseId(at)), status: "PENDING", ...NO_LOG });
    }
  }
  return sortItems(items, date, timezone);
}

/** Las rutinas de un día y los cuidados sueltos. */
export async function careOfDay(ctx: HouseholdContext, { date, petId }: Scope, pets: ReadonlyMap<string, PetRow>, t: Translate): Promise<TodayItem[]> {
  const { db, now } = ctx;
  const { timezone } = ctx.household;
  const [from, to] = range(date, timezone);
  const isCurrentPet = (id: string | null) => (id === null ? [...pets.values()].some(isCurrent) : isCurrent(pets.get(id) as PetRow));
  // Con una mascota, también lo de todas.
  let logs = db.selectFrom("pets_care_log").selectAll().where("forDate", "=", date).where("undoneAt", "is", null);
  let tasksQuery = careTaskQuery(db);
  if (petId !== undefined) {
    logs = logs.where((eb) => eb.or([eb("petId", "=", petId), eb("petId", "is", null)]));
    tasksQuery = tasksQuery.where((eb) => eb.or([eb("petId", "=", petId), eb("petId", "is", null)]));
  }
  const [rows, allTasks] = await Promise.all([logs.orderBy("id").execute(), tasksQuery.orderBy("id").execute()]);
  const tasks = new Map(allTasks.map((task) => [task.id, task]));
  const due = allTasks.filter((task) => task.isActive && isCurrentPet(task.petId) && careSlotsOn(task, date).length > 0);
  const ids = [...new Set([...due.map((task) => task.id), ...rows.flatMap((row) => (row.careTaskId === null ? [] : [row.careTaskId]))])];
  const [reminders, fixed, rotations] = await Promise.all([
    routineReminders(db, due.map((task) => task.id)).where("dueAt", ">=", from).where("dueAt", "<", to).execute(),
    fixedAssignees(db, ids, { activeOnly: true }),
    loadRotations(db, { refs: ids.filter((id) => tasks.get(id)?.assignment === "ROTATION").map(careTaskRef) }),
  ]);
  const eligible = await eligibilityOf(db, [...new Set(rotations.flatMap((rotation) => rotation.memberIds))], "pets");
  const assigneesOf = (careTaskId: string): string[] => {
    const task = tasks.get(careTaskId);
    if (task?.assignment === "FIXED") return fixed.get(careTaskId) ?? [];
    const rotation = task?.assignment === "ROTATION" ? rotations.find((item) => item.ref?.entityId === careTaskId) : undefined;
    const member = rotation ? assigneeFor(rotation, date, eligible) : null;
    return member === null ? [] : [member];
  };

  const items: TodayItem[] = [];
  const routineId = (careTaskId: string, slot: string) => `routine:${careTaskId}:${date}:${slot}`;
  for (const row of rows) {
    const task = row.careTaskId === null ? undefined : tasks.get(row.careTaskId);
    const isRoutine = task !== undefined && row.slot !== null;
    items.push({
      id: isRoutine ? routineId(task.id, row.slot as string) : `extra:${row.id}`,
      kind: isRoutine ? "ROUTINE" : "EXTRA",
      petId: row.petId,
      petName: row.petId === null ? null : (pets.get(row.petId)?.name ?? null),
      title: task?.title ?? row.title ?? t(`pets.careTaskKind.${row.kind}`),
      detail: null,
      careKind: row.kind,
      medicationId: null,
      careTaskId: row.careTaskId,
      time: row.slot ?? toPlainTime(row.loggedAt, timezone),
      scheduledAt: row.slot === null ? null : zonedInstant(row.forDate, row.slot, timezone).toISOString(),
      assigneeMemberIds: task ? assigneesOf(task.id) : [],
      status: row.status,
      log: { id: row.id, loggedAt: row.loggedAt.toISOString(), loggedByMemberId: row.loggedByMemberId, notes: row.notes, canUndo: canUndoLog(ctx, "pets.care.log", row.loggedByMemberId) },
    });
  }
  const seen = new Set(items.map((item) => item.id));
  for (const task of due) {
    for (const slot of careSlotsOn(task, date)) {
      const at = zonedInstant(date, slot, timezone);
      const isFuture = at.getTime() > now.getTime();
      if (seen.has(routineId(task.id, slot))) continue;
      if (!isFuture && !reminders.some((row) => row.refId === task.id && row.dueAt?.getTime() === at.getTime())) continue;
      items.push({
        id: routineId(task.id, slot),
        kind: "ROUTINE",
        petId: task.petId,
        petName: task.petId === null ? null : (pets.get(task.petId)?.name ?? null),
        title: task.title,
        detail: null,
        careKind: task.kind,
        medicationId: null,
        careTaskId: task.id,
        time: slot,
        scheduledAt: at.toISOString(),
        assigneeMemberIds: assigneesOf(task.id),
        // Omitida sola o desmarcada, sigue viéndose sin marcar (RF-MAS-102 b).
        status: isFuture ? "PENDING" : "LATE",
        ...NO_LOG,
      });
    }
  }
  return items.sort(byClock);
}

/** Las tomas que nadie ha marcado, de cualquier día y de la más antigua a la más reciente (RF-MAS-46 b y c). */
export async function unconfirmedDoses(db: TenantDb, filter: { petId?: string | undefined; medicationId?: string | undefined }): Promise<UnconfirmedDose[]> {
  let query = db
    .selectFrom("core_reminder as r")
    .innerJoin("pets_medication as m", "m.id", "r.refId")
    .innerJoin("pets_pet as p", "p.id", "m.petId")
    .select(["r.id", "r.dueAt", "m.id as medicationId", "m.name as medicationName", "m.dose", "p.id as petId", "p.name as petName"])
    .where("r.refModule", "=", "pets")
    .where("r.refType", "=", "medication")
    .where("r.status", "=", "UNCONFIRMED");
  if (filter.petId !== undefined) query = query.where("m.petId", "=", filter.petId);
  if (filter.medicationId !== undefined) query = query.where("m.id", "=", filter.medicationId);
  const seen = new Set<string>();
  return (await query.orderBy("r.dueAt").orderBy("m.id").orderBy("r.id").execute()).flatMap(({ id: _id, dueAt, ...dose }) => {
    const scheduledAt = dueAt?.toISOString() ?? "";
    // Dos horas que el cambio de verano junta son una sola toma.
    if (seen.has(`${dose.medicationId}|${scheduledAt}`)) return [];
    seen.add(`${dose.medicationId}|${scheduledAt}`);
    return [{ ...dose, scheduledAt }];
  });
}

/** Todas las mascotas del hogar (o la pedida), por id. */
export async function petsById(db: TenantDb, petId?: string): Promise<Map<string, PetRow>> {
  let query = petQuery(db);
  if (petId !== undefined) query = query.where("id", "=", petId);
  return new Map((await query.execute()).map((pet) => [pet.id, pet]));
}
