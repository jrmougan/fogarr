import {
  isReminderOverdue,
  pendingReminderNotice,
  reminderDueOn,
  reminderNoticeKey,
  REMINDER_FOLLOW_UP_DAYS,
  REMINDER_MAX_LEAD_MINUTES,
  REMINDER_MAX_OVERDUE_MINUTES,
  type ReminderDue,
  type ReminderNotice,
} from "@fogarr/core/kernel";
import { addToPlainDate, startOfDayUtc, toPlainDate, todayIn } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { documentReadersFrom, entityReadersFrom, documentsOfActiveModules } from "@/core/document-access";
import { isMemberScopedRef, membersWhoSee } from "@/core/entity-visibility";
import { emitFrom } from "@/core/events";
import { defineJob, forEachCoreHousehold, type HouseholdJobScope } from "@/core/jobs";
import { logger } from "@/core/kernel";
import { notifyFrom, reminderNoticePrefix } from "@/core/notifications";
import { remindersConfig } from "./config";
import { advanceRoutines, wallClock } from "./routines";
import { activeReminderModules, baseQuery, dueOf, lockReminder, lockSeries, refOf, titleParam, type ReminderRecord } from "./store";

export const REMINDERS_SCAN_JOB = "core.reminders.scan";

/** Parte del texto del aviso según lo que falte, EN EL MOMENTO del aviso. */
function bodyKeyOf(due: ReminderDue, notice: ReminderNotice, timeZone: string): string {
  // Rutina o tarea con hora que sigue sin marcar pasado su margen (RF-NUC-169 e): texto propio.
  if (notice.reason === "OVERDUE") return "core.notifications.reminderMissed.body";
  const suffix = due.dueAt === null ? "Date" : "DateTime";
  const base = "core.notifications.reminderDue";
  if (notice.reason !== "DUE" && isReminderOverdue(due, timeZone, notice.at)) return `${base}.overdue${suffix}`;
  if (toPlainDate(notice.at, timeZone) === reminderDueOn(due, timeZone)) return `${base}.today${suffix}`;
  return due.dueAt === null ? `${base}.date` : `${base}.dateTime`;
}

/** Lo que decide los avisos de un recordatorio, también las opciones de rutina (RF-NUC-169 e y f). */
const noticeInput = (record: Pick<ReminderRecord, "dueDate" | "dueAt" | "leadTimes" | "snoozedUntil" | "noticedUntil" | "missedPolicy" | "overdueNotifyMinutes">) => ({
  due: dueOf(record),
  leadTimes: record.leadTimes,
  snoozedUntil: record.snoozedUntil,
  noticedUntil: record.noticedUntil,
  missedPolicy: record.missedPolicy,
  overdueNotifyMinutes: record.overdueNotifyMinutes,
});

/**
 * De un recordatorio solo se escribe por correo cuando ya está vencido, y UNA vez por vencimiento
 * (RF-NUC-92). Ni el aviso previo, ni el de su hora, ni las rutinas y tomas, que tienen los suyos.
 */
async function isFirstOverdueMail(tx: TenantDb, record: ReminderRecord, notice: ReminderNotice, timeZone: string): Promise<boolean> {
  const due = dueOf(record);
  if (record.missedPolicy !== "KEEP" || notice.reason === "DUE" || !isReminderOverdue(due, timeZone, notice.at)) return false;
  const mailed = await tx
    .selectFrom("core_notification")
    .select("id")
    .where("dedupeKey", "like", `${reminderNoticePrefix(record.id, due)}%`)
    .where("emailStatus", "in", ["PENDING", "SENT"])
    .limit(1)
    .executeTakeFirst();
  return mailed === undefined;
}

const activeMemberIds = async (tx: TenantDb): Promise<string[]> => (await tx.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").execute()).map((row) => row.id);

/** Avisa de un recordatorio si sigue tocando. La fila bloqueada decide: otra réplica espera y ya no encuentra aviso. */
async function notifyReminder(scope: HouseholdJobScope, reminderId: string): Promise<boolean> {
  const { timezone } = scope.household;
  return scope.db.transaction(async (tx) => {
    // El mismo orden que todo lo demás (hogar → serie → fila): sin él, una baja que reasigna
    // turnos y este aviso se bloquean en orden inverso.
    await lockSeries(tx);
    const record = await lockReminder(tx, { id: reminderId });
    if (!record || record.status !== "PENDING") return false;
    const due = dueOf(record);
    const notice = pendingReminderNotice(noticeInput(record), timezone, scope.now);
    if (!notice) return false;
    await tx.updateTable("core_reminder").set({ noticedUntil: scope.now, updatedAt: scope.now }).where("id", "=", record.id).execute();
    // La caducidad de un documento (RF-NUC-75 d) y lo de una entidad con permiso de lectura propio,
    // solo a quien puede leerlo ahora.
    const { ref, assigneeMemberIds } = record;
    const { disabledModules } = remindersConfig();
    const byKind =
      ref === null
        ? null
        : ref.moduleId === "core" && ref.entityType === "document"
          ? await documentReadersFrom(tx, ref.entityId, { disabledModules })
          : await entityReadersFrom(tx, ref.moduleId, ref.entityType, { disabledModules });
    // Y lo de una entidad que no ve todo el hogar, a quien la ve: quien dejó de verla sigue asignado hasta que su módulo lo cambie.
    const allowed = (await isMemberScopedRef(ref)) ? await membersWhoSee(tx, ref, byKind ?? (await activeMemberIds(tx))) : byKind;
    const isDocument = ref?.moduleId === "core" && ref.entityType === "document";
    const assigned = allowed?.filter((id) => assigneeMemberIds.includes(id)) ?? [];
    // Si ningún asignado puede leerla ya (le cambiaron el rol), a todos los que sí: no se pierde el plazo.
    const readers = isDocument || assigned.length === 0 ? allowed : assigned;
    // Con asignados, solo ellos; sin asignados, todos. `notifyFrom` descarta a quien no tiene
    // cuenta, causó baja o no tiene acceso al módulo (RF-NUC-82).
    if (readers === null || readers.length > 0) await notifyFrom(
      { householdId: scope.householdId, db: tx, actorMemberId: null, now: scope.now },
      {
        type: "core.reminder.due",
        recipients: readers ?? (record.assigneeMemberIds.length > 0 ? record.assigneeMemberIds : "all"),
        titleKey: "core.notifications.reminderDue.title",
        bodyKey: bodyKeyOf(due, notice, timezone),
        params: { title: titleParam(record), due: wallClock(due, timezone) },
        ref: refOf(record),
        dedupeKey: reminderNoticeKey(record.id, due, notice),
        email: await isFirstOverdueMail(tx, record, notice, timezone),
      },
    );
    await emitFrom(
      { householdId: scope.householdId, db: tx, actor: scope.actor, now: scope.now },
      "core.reminder.due",
      { reminderId: record.id, ...(record.ref ? { ref: record.ref } : {}), kind: record.kind, leadMinutes: notice.leadMinutes },
    );
    return true;
  });
}

async function scanHousehold(scope: HouseholdJobScope): Promise<number> {
  const { timezone } = scope.household;
  const today = todayIn(timezone, scope.now);
  // Los módulos inactivos en el hogar o retirados de la instancia están en pausa (RF-NUC-86).
  const active = await activeReminderModules(scope.db);

  // Primero las rutinas y las tomas que nadie marcó (RF-NUC-169): así la ocurrencia nueva recibe
  // en este mismo pase el aviso de su hora.
  const routines = await advanceRoutines(scope, active, REMINDERS_SCAN_JOB);

  // Ventana en la que puede haber algún aviso; un aplazamiento puede caer fuera de ella.
  const from = addToPlainDate(today, { days: -Math.max(REMINDER_FOLLOW_UP_DAYS, REMINDER_MAX_OVERDUE_MINUTES / 1_440) - 2 });
  const to = addToPlainDate(today, { days: REMINDER_MAX_LEAD_MINUTES / 1_440 + 2 });
  const rows = await baseQuery(scope.db)
    .where("status", "=", "PENDING")
    .where("noticedUntil", "<", scope.now)
    .where((eb) =>
      eb.or([
        eb("refModule", "is", null),
        ...(active.length > 0 ? [eb("refModule", "in", active)] : []),
        // La caducidad de un documento: general o de un módulo activo (RF-NUC-167 f).
        eb.and([eb("refModule", "=", "core"), eb("refType", "=", "document"), eb("refId", "in", documentsOfActiveModules(scope.db, active))]),
      ]),
    )
    .where((eb) =>
      eb.or([
        eb.and([eb("dueDate", ">=", from), eb("dueDate", "<=", to)]),
        eb.and([eb("dueAt", ">=", startOfDayUtc(from, timezone)), eb("dueAt", "<", startOfDayUtc(to, timezone))]),
        eb("snoozedUntil", "is not", null),
      ]),
    )
    .orderBy("id")
    .execute();

  // Cada uno falla por separado: uno que no se puede avisar no calla a los demás.
  let notified = 0;
  let failed = routines.failed;
  for (const row of rows) {
    try {
      if (pendingReminderNotice(noticeInput(row), timezone, scope.now) === null) continue;
      if (await notifyReminder(scope, row.id)) notified += 1;
    } catch (error) {
      failed += 1;
      logger.error({ job: REMINDERS_SCAN_JOB, householdId: scope.householdId, reminderId: row.id, err: error }, "aviso de recordatorio fallido");
    }
  }
  if (failed > 0) throw new Error(`${failed} recordatorios sin avisar`);
  return notified;
}

/**
 * Un pase de avisos por todos los hogares que no están archivados (RF-NUC-81). Repetirlo, o
 * ejecutarlo en varias réplicas a la vez, no duplica nada: cada aviso avanza `noticedUntil` en
 * la misma transacción que lo escribe.
 */
export async function scanReminders(options: { now: Date; signal?: AbortSignal | undefined }): Promise<{ households: number; notified: number }> {
  let notified = 0;
  const { visited } = await forEachCoreHousehold(
    REMINDERS_SCAN_JOB,
    // «Saldando cuentas» solo cambia Gastos: la caldera hay que revisarla igual.
    { now: options.now, statuses: ["ACTIVE", "SETTLING"], ...(options.signal ? { signal: options.signal } : {}) },
    async (scope) => {
      notified += await scanHousehold(scope);
    },
  );
  return { households: visited, notified };
}

export const remindersScanJob = defineJob({
  name: REMINDERS_SCAN_JOB,
  cron: "*/5 * * * *",
  handler: async () => async (_payload, run) => {
    const { households, notified } = await scanReminders({ now: run.now, signal: run.signal });
    if (notified > 0) logger.info({ job: REMINDERS_SCAN_JOB, households, notified }, "recordatorios avisados");
  },
});
