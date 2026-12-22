import type { MedicationPlan } from "@fogarr/module-pets/domain/medication-schedule";
import { fixedTimes, followingDose, isPlannedDose, nextFixedDose, nextSequentialDose, unconfirmedAfterMinutes } from "@fogarr/module-pets/domain/medication-schedule";
import type { PetDoseStatus } from "@fogarr/module-pets/domain/enums";
import { toPlainDate, toPlainTime, zonedInstant } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { cancelByKeyFrom, completeFrom, lockSeries, reminderPauses, skipFrom, syncFrom, upsertFrom, type ReminderInput, type ReminderPause } from "@/core/reminders";
import { isCurrent, refOf, type PetRow, type PetsSource } from "./common";
import { activeCarers } from "./declare-reminder";
import { doseKey, REMINDER } from "./reminder-keys";

// Los avisos de las tomas (RF-MAS-41 y RF-MAS-46). Cada toma programada es una ocurrencia de un
// recordatorio `CONFIRM` del núcleo: una serie diaria por hora fija, o solo la próxima en las pautas que
// van de una en una. `settleDoses` las deja como deben estar mirando lo que hay (filas marcadas y
// recordatorios), así que vale igual tras marcar, tras un evento repetido o desordenado y en el repaso
// diario; si todo está bien no escribe nada. Se llama con la mascota y la medicación ya bloqueadas.

export const medicationQuery = (db: TenantDb) => db.selectFrom("pets_medication").selectAll();
export type MedicationRow = Awaited<ReturnType<ReturnType<typeof medicationQuery>["executeTakeFirstOrThrow"]>>;

const ms = (date: Date): number => date.getTime();
const after = (date: Date): Date => new Date(ms(date) + 1);

/** ¿Admite la medicación que una toma vuelva a quedar sin confirmar? Cancelada o sin mascota en casa, sus avisos ya no existen. */
export const keepsDoses = (pet: PetRow, medication: MedicationRow): boolean => isCurrent(pet) && medication.status !== "CANCELLED";

/** Recordatorios de tomas de unas medicaciones, sin los retirados. */
export const doseReminders = (db: TenantDb, medicationIds: readonly string[]) =>
  db
    .selectFrom("core_reminder")
    .select(["id", "refId", "status", "dueAt", "dedupeKey", "completedAt", "updatedAt", "completedByMemberId"])
    .where("refModule", "=", "pets")
    .where("refType", "=", "medication")
    .where("refId", "in", medicationIds.length > 0 ? [...medicationIds] : [""])
    .where("kind", "=", REMINDER.dose)
    .where("status", "<>", "CANCELLED");
export type DoseReminder = Awaited<ReturnType<ReturnType<typeof doseReminders>["execute"]>>[number];

type DoseInput = Extract<ReminderInput, { titleKey: string }>;

/** Lo que se declara de una toma. `slot`: su hora en una pauta de horas fijas; `null`, la próxima de las que van de una en una. */
function inputOf(pet: PetRow, medication: MedicationRow, slot: string | null, dueAt: Date, carers: readonly string[], timeZone: string): DoseInput {
  return {
    ref: refOf("medication", medication.id),
    kind: REMINDER.dose,
    dedupeKey: doseKey(medication.id, slot ?? "next"),
    titleKey: "pets.reminder.dose",
    titleParams: { pet: pet.name, medication: medication.name },
    dueAt,
    ...(slot === null ? {} : { recurrence: { unit: "DAY" as const, every: 1, anchor: "DUE" as const, ...(medication.endDate === null ? {} : { until: medication.endDate }) } }),
    leadTimes: [0],
    missedPolicy: "CONFIRM",
    overdueNotifyMinutes: unconfirmedAfterMinutes(medication, slot, timeZone),
    assigneeMemberIds: carers,
  };
}

/** Tomas que ya no se declaran desde `from`: las marcadas (con su estado) y las que el núcleo ya cerró o dejó sin confirmar (`null`). */
async function takenDoses(tx: TenantDb, medicationId: string, from: Date): Promise<Map<number, PetDoseStatus | null>> {
  const taken = new Map<number, PetDoseStatus | null>();
  for (const row of await doseReminders(tx, [medicationId]).where("status", "<>", "PENDING").where("dueAt", ">=", from).execute()) if (row.dueAt) taken.set(ms(row.dueAt), null);
  for (const row of await tx.selectFrom("pets_medication_dose").select(["scheduledAt", "status"]).where("medicationId", "=", medicationId).where("scheduledAt", ">=", from).execute()) {
    if (row.scheduledAt) taken.set(ms(row.scheduledAt), row.status);
  }
  return taken;
}

const slotOfKey = (medicationId: string, key: string | null): string | null => {
  const prefix = doseKey(medicationId, "");
  return key?.startsWith(prefix) ? key.slice(prefix.length) : null;
};

/** La primera toma de una hora desde `from` que nadie ha marcado ni cerrado. */
function nextFree(plan: MedicationPlan, slot: string, from: Date, taken: ReadonlyMap<number, unknown>, timeZone: string): Date | null {
  let at = nextFixedDose(plan, slot, from, timeZone);
  while (at !== null && taken.has(ms(at))) at = nextFixedDose(plan, slot, after(at), timeZone);
  return at;
}

/** La siguiente prevista tras `at`, marcada o no. `slot`: como en `inputOf`. */
const following = (plan: MedicationPlan, slot: string | null, at: Date, timeZone: string): Date | null =>
  slot === null ? followingDose(plan, at, timeZone) : nextFixedDose(plan, slot, after(at), timeZone);

/** ¿Tocaba y venció en una pausa? Entonces no se crea (RF-NUC-169 m); las de una parada del servidor, sí. */
const fellInPause = (plan: MedicationPlan, at: Date, pauses: readonly ReminderPause[], timeZone: string): boolean =>
  pauses.some(({ from, to }) => ms(at) >= ms(from) && ms(at) + unconfirmedAfterMinutes(plan, null, timeZone) * 60_000 <= ms(to));

/** Las previstas entre dos tomas (sin ellas) que nadie ha marcado ni cerrado. */
async function freeBetween(tx: TenantDb, medication: MedicationRow, slot: string | null, from: Date, to: Date, timeZone: string): Promise<Date[]> {
  const taken = await takenDoses(tx, medication.id, from);
  const pauses = slot === null ? await reminderPauses(tx, "pets") : [];
  const free: Date[] = [];
  for (let at = following(medication, slot, from, timeZone); at !== null && ms(at) < ms(to); at = following(medication, slot, at, timeZone)) {
    if (!taken.has(ms(at)) && !fellInPause(medication, at, pauses, timeZone)) free.push(at);
  }
  return free;
}

/** Deja sin confirmar, sin aviso, tomas ya llegadas que aún no tenían recordatorio. Usa la clave de su serie: después hay que declarar la vigente. */
async function leaveUnconfirmed(source: PetsSource, pet: PetRow, medication: MedicationRow, slot: string | null, doses: readonly Date[], carers: readonly string[], timeZone: string): Promise<void> {
  for (const at of doses) {
    await upsertFrom(source, inputOf(pet, medication, slot, at, carers, timeZone));
    await cancelByKeyFrom(source, doseKey(medication.id, slot ?? "next"));
  }
}

/** Una toma cerrada desde el NÚCLEO: su hora en la serie, su vencimiento y cuándo se cerró. */
export interface ClosedDose {
  slot: string;
  dueAt: Date;
  at: Date;
}

export interface SettleDosesOptions {
  /**
   * La que acaba de cerrarse desde el NÚCLEO. Marcada tarde, cuando ya había llegado la siguiente de su
   * serie, el núcleo salta a la posterior: aquí se recupera la que se habría perdido.
   */
  closed?: ClosedDose | undefined;
}

/** Deja los avisos de una medicación como deben estar. */
export async function settleDoses(source: PetsSource, pet: PetRow, medication: MedicationRow, timeZone: string, options: SettleDosesOptions = {}): Promise<void> {
  // Terminada: su última toma puede seguir esperando a que alguien la marque; la cierra el núcleo.
  if (medication.status === "COMPLETED" || medication.status === "CANCELLED" || !isCurrent(pet)) return;
  const { db: tx, now } = source;
  const ref = refOf("medication", medication.id);
  const times = fixedTimes(medication, timeZone);
  if (medication.status === "PAUSED" || medication.schedule === "AS_NEEDED") {
    await syncFrom(source, ref, []);
    await storeNext(tx, medication, null);
    return;
  }
  await lockSeries(tx);
  const carers = await activeCarers(tx, pet);
  const from = async () => {
    const pending = await doseReminders(tx, [medication.id]).where("status", "=", "PENDING").execute();
    const instants = [now, options.closed?.dueAt, medication.nextDoseAt, ...pending.map((row) => row.dueAt)].filter((at): at is Date => at instanceof Date);
    return { pending, taken: await takenDoses(tx, medication.id, new Date(Math.min(...instants.map(ms)))) };
  };
  let { pending, taken } = await from();
  // Una ya marcada no puede seguir pendiente: avisaría de lo hecho.
  const logged = pending.filter((row) => row.dueAt !== null && ms(row.dueAt) <= ms(now) && taken.get(ms(row.dueAt)));
  if (logged.length > 0) {
    for (const row of logged) await closeDose(source, pet, medication, row, taken.get(ms(row.dueAt as Date)) as PetDoseStatus, timeZone);
    ({ pending, taken } = await from());
  }
  const pendingOf = (slot: string) => pending.find((row) => row.dedupeKey === doseKey(medication.id, slot));
  const hasArrived = (row: DoseReminder | undefined): row is DoseReminder & { dueAt: Date } => row !== undefined && row.dueAt !== null && ms(row.dueAt) <= ms(now);

  if (times === null) {
    let next = medication.nextDoseAt ?? nextSequentialDose(medication, now, timeZone);
    let since: Date | undefined;
    const pauses = next !== null && ms(next) <= ms(now) ? await reminderPauses(tx, "pets") : [];
    // Una a una desde la última prevista, sin saltarse ninguna aunque ya haya pasado (RF-MAS-46 g), salvo las
    // de una pausa: tras ella se sigue con la vigente.
    while (next !== null && (taken.has(ms(next)) || fellInPause(medication, next, pauses, timeZone))) {
      since = next;
      next = followingDose(medication, next, timeZone);
    }
    // Lo que tocaba avisar en una pausa se da por descartado (RF-NUC-86).
    for (const { to } of pauses) if (since !== undefined && ms(since) < ms(to)) since = to;
    const current = pendingOf("next");
    // Cambió la pauta con una sin marcar: se queda sin confirmar, no se mueve.
    if (hasArrived(current) && next?.getTime() !== ms(current.dueAt)) await cancelByKeyFrom(source, doseKey(medication.id, "next"));
    await syncFrom(source, ref, next === null ? [] : [{ ...inputOf(pet, medication, null, next, carers, timeZone), noticeSince: since }]);
    await storeNext(tx, medication, next);
    return;
  }

  const inputs: DoseInput[] = [];
  for (const slot of times) {
    const current = pendingOf(slot);
    let due: Date | null = null;
    let since: Date | undefined;
    if (hasArrived(current)) {
      // La que ya ha llegado y nadie ha marcado sigue siendo la pendiente: la deja sin confirmar el núcleo.
      if (isPlannedDose(medication, current.dueAt, timeZone)) due = current.dueAt;
      else {
        // Una serie que nació el día en que el cambio de verano se salta su hora quedó anclada a la siguiente.
        const right = zonedInstant(toPlainDate(current.dueAt, timeZone), slot, timeZone);
        if (isPlannedDose(medication, right, timeZone) && !taken.has(ms(right))) due = right;
        else await cancelByKeyFrom(source, doseKey(medication.id, slot));
      }
    } else if (options.closed?.slot === slot) {
      const { dueAt, at } = options.closed;
      const lost = await freeBetween(tx, medication, slot, dueAt, after(at), timeZone);
      const [first] = lost;
      // Vuelve a ser la pendiente, con su aviso; las posteriores las crea el núcleo. Si ya hay una posterior
      // cerrada, la serie no puede retroceder: se quedan sin confirmar.
      if (first !== undefined && ![...taken.keys()].some((key) => key > ms(first) && toPlainTime(new Date(key), timeZone) === slot)) {
        due = first;
        since = dueAt;
      } else await leaveUnconfirmed(source, pet, medication, slot, lost, carers, timeZone);
    }
    due ??= nextFree(medication, slot, now, taken, timeZone);
    if (due !== null) inputs.push({ ...inputOf(pet, medication, slot, due, carers, timeZone), noticeSince: since });
  }
  await syncFrom(source, ref, inputs);
  await storeNext(tx, medication, null);
}

/** `nextDoseAt` solo la llevan las pautas de una en una. No es una edición: no cambia `updatedAt`. */
export async function storeNext(tx: TenantDb, medication: MedicationRow, next: Date | null): Promise<void> {
  if (medication.nextDoseAt?.getTime() === next?.getTime()) return;
  await tx.updateTable("pets_medication").set({ nextDoseAt: next }).where("id", "=", medication.id).execute();
}

/** Cierra el recordatorio abierto de una toma recién marcada. */
async function closeDose(source: PetsSource, pet: PetRow, medication: MedicationRow, reminder: DoseReminder, status: PetDoseStatus, timeZone: string, doneAt?: Date): Promise<void> {
  const { now } = source;
  const slot = slotOfKey(medication.id, reminder.dedupeKey);
  if (reminder.status === "PENDING" && reminder.dueAt !== null && slot !== null && slot !== "next" && medication.status === "ACTIVE") {
    // Ya llegó la siguiente de su serie y el trabajo del núcleo aún no ha pasado: al completarla tarde, el
    // núcleo saltaría a la posterior. Se declara antes esa siguiente, con su aviso.
    const taken = await takenDoses(source.db, medication.id, reminder.dueAt);
    const next = nextFree(medication, slot, after(reminder.dueAt), taken, timeZone);
    if (next !== null && ms(next) <= ms(now)) {
      await cancelByKeyFrom(source, doseKey(medication.id, slot));
      await upsertFrom(source, { ...inputOf(pet, medication, slot, next, await activeCarers(source.db, pet), timeZone), noticeSince: reminder.dueAt });
    }
  }
  if (status === "GIVEN") await completeFrom(source, reminder.id, { doneAt });
  else await skipFrom(source, reminder.id);
}

export type EarlierDose = "NONE" | "ARRIVED" | "WAITING";

/**
 * ¿Queda sin marcar en la misma serie una toma anterior a `at`? Si aún no ha llegado (`WAITING`), `at` no se
 * puede marcar: su serie la daría por hecha. Si ya llegó, `closeDosesAt` la deja sin confirmar.
 */
export async function earlierDose(source: PetsSource, medication: MedicationRow, at: Date, timeZone: string): Promise<EarlierDose> {
  const earlier = await earlierReminders(source, medication, at, timeZone);
  if (earlier.length === 0) return "NONE";
  for (const { slot, dueAt } of earlier) {
    const doses = [dueAt, ...(await freeBetween(source.db, medication, slot === "next" ? null : slot, dueAt, at, timeZone))];
    if (doses.some((dose) => ms(dose) > ms(source.now))) return "WAITING";
  }
  return "ARRIVED";
}

async function earlierReminders(source: PetsSource, medication: MedicationRow, at: Date, timeZone: string): Promise<{ slot: string; dueAt: Date }[]> {
  const day = toPlainDate(at, timeZone);
  const times = fixedTimes(medication, timeZone);
  const slots = times === null ? ["next"] : times.filter((time) => ms(zonedInstant(day, time, timeZone)) === ms(at));
  const rows = await doseReminders(source.db, [medication.id]).where("status", "=", "PENDING").where("dueAt", "<", at).execute();
  return rows.flatMap((row) => {
    const slot = slotOfKey(medication.id, row.dedupeKey);
    return slot !== null && slots.includes(slot) && row.dueAt !== null ? [{ slot, dueAt: row.dueAt }] : [];
  });
}

/**
 * La toma de `at` acaba de quedar marcada (su fila ya está escrita): cierra todos sus recordatorios y deja
 * al día los demás, en la transacción de la marca. `doneAt`: cuándo se dio.
 * `closed`: si quien la cerró fue el núcleo.
 */
export async function closeDosesAt(source: PetsSource, pet: PetRow, medication: MedicationRow, at: Date, status: PetDoseStatus, timeZone: string, { doneAt, closed }: { doneAt?: Date; closed?: ClosedDose | undefined } = {}): Promise<void> {
  const { db: tx } = source;
  await lockSeries(tx);
  if (medication.status === "ACTIVE" && isCurrent(pet)) {
    // Marcada con la anterior de su serie sin marcar (por adelantado, o tras una parada del trabajo): esa y
    // las que hubiera entre las dos quedan ya sin confirmar (RF-NUC-169 m) y la marcada pasa a ser la
    // vigente, que se cierra. Si no, el núcleo la crearía y avisaría de algo hecho.
    const earlier = await earlierReminders(source, medication, at, timeZone);
    const carers = earlier.length > 0 ? await activeCarers(tx, pet) : [];
    for (const { slot: key, dueAt } of earlier) {
      const slot = key === "next" ? null : key;
      const between = await freeBetween(tx, medication, slot, dueAt, at, timeZone);
      await cancelByKeyFrom(source, doseKey(medication.id, key));
      await leaveUnconfirmed(source, pet, medication, slot, between, carers, timeZone);
      await upsertFrom(source, inputOf(pet, medication, slot, at, carers, timeZone));
    }
  }
  for (const reminder of await doseReminders(tx, [medication.id]).where("status", "in", ["PENDING", "UNCONFIRMED"]).where("dueAt", "=", at).orderBy("id").execute()) {
    await closeDose(source, pet, medication, reminder, status, timeZone, doneAt);
  }
  await settleDoses(source, pet, medication, timeZone, { closed });
}

/** La hora de su serie: la de la clave o, si el cierre ya la dejó libre, la de su vencimiento. */
export const slotOfReminder = (medicationId: string, key: string | null | undefined, dueAt: Date, timeZone: string): string => slotOfKey(medicationId, key ?? null) ?? toPlainTime(dueAt, timeZone);
