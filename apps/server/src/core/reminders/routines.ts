import { reminderDueOn, reminderDueStart, reminderUnconfirmedKey, REMINDER_NOTICE_GRACE_MS, type ReminderDue } from "@fogarr/core/kernel";
import { toPlainTime, todayIn } from "@fogarr/core/lib/dates";
import type { HouseholdJobScope } from "@/core/jobs";
import { logger } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { baseQuery, closeReminder, dueOf, lockReminder, lockSeries, markUnconfirmed, refOf, routineJump, titleParam, tomaMissedAt, tomaNext, type ReminderSource } from "./store";

// Rutinas y tomas que nadie marca (RF-NUC-169 c, j, l y m), en el trabajo `core.reminders.scan`,
// ANTES del pase de avisos. Cada transición va en su transacción, con `lockSeries` y la fila
// bloqueada, y vuelve a mirar el estado tras bloquear: otra réplica, o alguien que la completa en
// ese instante, puede haber llegado antes, y entonces no se hace nada. Repetir el trabajo o
// lanzarlo dos veces a la vez no duplica ni filas ni avisos.

/** Tomas sin confirmar que se crean, como mucho, por serie y pase tras una parada; el siguiente pase sigue. */
export const MAX_UNCONFIRMED_PER_PASS = 60;

/**
 * El vencimiento como número para ICU: su fecha y hora DE PARED en la zona del hogar, escritas
 * como si fueran UTC, que es la zona del traductor. Así el texto, que se compone al leerlo en
 * el idioma de cada cual, da siempre la hora del hogar.
 */
export function wallClock(due: ReminderDue, timeZone: string): number {
  const time = due.dueAt === null ? "00:00" : toPlainTime(due.dueAt, timeZone);
  return Date.parse(`${reminderDueOn(due, timeZone)}T${time}:00.000Z`);
}

const sourceOf = (scope: HouseholdJobScope, db: ReminderSource["db"]): ReminderSource => ({ householdId: scope.householdId, db, now: scope.now });

/** Rutina `SKIP`: si ya llegó la siguiente, la pendiente se omite sola y la serie salta a la vigente. */
async function skipRoutine(scope: HouseholdJobScope, reminderId: string): Promise<boolean> {
  const { timezone } = scope.household;
  return scope.db.transaction(async (tx) => {
    await lockSeries(tx);
    const record = await lockReminder(tx, { id: reminderId });
    if (!record || record.status !== "PENDING" || record.missedPolicy !== "SKIP") return false;
    const jump = routineJump(record, timezone, scope.now);
    if (jump === null) return false;
    // La nueva conserva el aviso de su hora aunque el trabajo la cree unos minutos después:
    // cuentan los avisos posteriores al vencimiento de la anterior a ella.
    await closeReminder(sourceOf(scope, tx), record, { kind: "skip", on: reminderDueOn(dueOf(record), timezone) }, timezone, {
      origin: "SYSTEM",
      next: { occurrence: jump.occurrence, noticedSince: reminderDueStart(jump.previous, timezone) },
    });
    return true;
  });
}

/**
 * Toma `CONFIRM`: pasado su margen (o llegada la siguiente) queda sin confirmar, se crea la
 * siguiente y se avisa UNA vez a los mismos destinatarios que el aviso de su hora, en la misma
 * transacción, solo si lleva menos de 24 horas así. Devuelve la siguiente, si se ha creado.
 */
async function leaveUnconfirmed(scope: HouseholdJobScope, reminderId: string): Promise<{ changed: boolean; nextId: string | null }> {
  const { timezone } = scope.household;
  return scope.db.transaction(async (tx) => {
    await lockSeries(tx);
    const record = await lockReminder(tx, { id: reminderId });
    if (!record || record.status !== "PENDING" || record.missedPolicy !== "CONFIRM" || record.dueAt === null) return { changed: false, nextId: null };
    const missedAt = tomaMissedAt(record, timezone);
    if (missedAt === null || missedAt.getTime() > scope.now.getTime()) return { changed: false, nextId: null };
    const due = dueOf(record);
    const { next } = await markUnconfirmed(sourceOf(scope, tx), record, timezone, { occurrence: tomaNext(record, timezone), noticedSince: reminderDueStart(due, timezone) });
    if (scope.now.getTime() - missedAt.getTime() < REMINDER_NOTICE_GRACE_MS) {
      await notifyFrom(
        { householdId: scope.householdId, db: tx, actorMemberId: null, now: scope.now },
        {
          type: "core.reminder.unconfirmed",
          recipients: record.assigneeMemberIds.length > 0 ? record.assigneeMemberIds : "all",
          titleKey: "core.notifications.reminderUnconfirmed.title",
          bodyKey: "core.notifications.reminderUnconfirmed.body",
          params: { title: titleParam(record), due: wallClock(due, timezone) },
          ref: refOf(record),
          dedupeKey: reminderUnconfirmedKey(record.id, due),
        },
      );
    }
    return { changed: true, nextId: next?.id ?? null };
  });
}

/**
 * Pase de rutinas y tomas de un hogar: solo las de los módulos activos y las manuales (las demás
 * están en pausa, RF-NUC-86), pendientes y ya vencidas. Cada serie falla por separado; quien
 * llama sigue con los avisos y da el fallo por el pase.
 */
export async function advanceRoutines(scope: HouseholdJobScope, activeModules: readonly string[], job: string): Promise<{ changed: number; failed: number }> {
  const { timezone } = scope.household;
  const today = todayIn(timezone, scope.now);
  const rows = await baseQuery(scope.db)
    .where("status", "=", "PENDING")
    .where("missedPolicy", "in", ["SKIP", "CONFIRM"])
    .where((eb) => eb.or([eb("refModule", "is", null), ...(activeModules.length > 0 ? [eb("refModule", "in", [...activeModules])] : [])]))
    .where((eb) => eb.or([eb("dueAt", "<=", scope.now), eb("dueDate", "<=", today)]))
    .orderBy("id")
    .execute();

  let changed = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      if (row.missedPolicy === "SKIP") {
        if (await skipRoutine(scope, row.id)) changed += 1;
        continue;
      }
      // Tras una parada se crean las intermedias, ya sin confirmar: se sigue con la nueva mientras toque.
      let id: string | null = row.id;
      for (let step = 0; id !== null && step < MAX_UNCONFIRMED_PER_PASS; step += 1) {
        const result: { changed: boolean; nextId: string | null } = await leaveUnconfirmed(scope, id);
        if (!result.changed) break;
        changed += 1;
        id = result.nextId;
      }
    } catch (error) {
      failed += 1;
      logger.error({ job, householdId: scope.householdId, reminderId: row.id, err: error instanceof Error ? error.message : String(error) }, "rutina de recordatorio fallida");
    }
  }
  return { changed, failed };
}
