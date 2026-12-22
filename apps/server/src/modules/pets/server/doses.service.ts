import { isPlannedDose, isSequential } from "@fogarr/module-pets/domain/medication-schedule";
import type { MedicationDose } from "@fogarr/module-pets/domain/types";
import type { PageQuery } from "@fogarr/core/contract";
import { DoneAtRequiredError, ForbiddenError } from "@fogarr/core/kernel";
import { createId, isClientId } from "@fogarr/core/lib/ids";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { emitFrom } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom, lockSeries, reopenFrom } from "@/core/reminders";
import { lockMedication } from "./care-reminders";
import { canUndoLog, doneAt, refOf, sourceOf, type PetRow, type PetsSource } from "./common";
import type { In, Out } from "./contract-types";
import { closeDosesAt, doseReminders, earlierDose, keepsDoses, settleDoses, slotOfReminder, storeNext, type ClosedDose, type DoseReminder, type MedicationRow } from "./dose-reminders";
import { idReused, invalid, notFound } from "./errors";

// Marcar tomas (RF-MAS-42 y RF-MAS-46). Es una operación de INTENCIÓN: vale la primera marca. La fila de la
// toma, el cierre de su recordatorio y la siguiente van en una transacción con la mascota y la medicación
// bloqueadas, así que dos personas a la vez dejan una sola fila.

const doseQuery = (db: TenantDb) => db.selectFrom("pets_medication_dose").selectAll();
export type DoseRow = Awaited<ReturnType<ReturnType<typeof doseQuery>["executeTakeFirstOrThrow"]>>;

/** Lo más pronto que se puede marcar una toma: con un día de antelación. */
const MAX_AHEAD_MS = 24 * 3_600_000;

export const toDose = (ctx: HouseholdContext, row: DoseRow): MedicationDose => ({
  id: row.id,
  medicationId: row.medicationId,
  petId: row.petId,
  scheduledAt: row.scheduledAt?.toISOString() ?? null,
  status: row.status,
  loggedAt: row.loggedAt.toISOString(),
  loggedByMemberId: row.loggedByMemberId,
  notes: row.notes,
  canUndo: canUndoLog(ctx, "pets.medication.logDose", row.loggedByMemberId),
});

type NewDose = Pick<DoseRow, "scheduledAt" | "status" | "loggedAt" | "loggedByMemberId" | "notes"> & { id?: string | undefined };

/** Escribe la fila de una toma, si nadie la ha escrito ya. */
async function insertDose(source: PetsSource, medication: MedicationRow, dose: NewDose): Promise<DoseRow | undefined> {
  const { db: tx, now, actor } = source;
  const row = await tx
    .insertInto("pets_medication_dose")
    .values({ ...dose, id: dose.id ?? createId(), petId: medication.petId, medicationId: medication.id, createdAt: now, updatedAt: now })
    .onConflict((conflict) => conflict.doNothing())
    .returningAll()
    .executeTakeFirst();
  if (row) {
    await emitFrom(
      { householdId: source.householdId, db: tx, actor, now },
      "pets.medicationDose.logged",
      { petId: medication.petId, medicationId: medication.id, doseId: row.id, status: row.status },
      { ref: refOf("medication", medication.id) },
    );
  }
  return row;
}

/**
 * Una toma cerrada desde el NÚCLEO deja su fila, con quien la marcó y cuándo (RF-MAS-42 c). Mira el estado de
 * AHORA: si entretanto se deshizo (sin confirmar) o ya tiene fila, nada.
 */
export async function absorbDose(source: PetsSource, medication: MedicationRow, reminder: DoseReminder): Promise<DoseRow | undefined> {
  if (reminder.dueAt === null || (reminder.status !== "DONE" && reminder.status !== "SKIPPED")) return undefined;
  return insertDose(
    { ...source, actor: { kind: source.actor.kind, memberId: reminder.completedByMemberId } },
    medication,
    { scheduledAt: reminder.dueAt, status: reminder.status === "DONE" ? "GIVEN" : "SKIPPED", loggedAt: reminder.completedAt ?? source.now, loggedByMemberId: reminder.completedByMemberId, notes: null },
  );
}

/** Lo que necesita `settleDoses` de una toma cerrada desde el núcleo. `key`: la que tenía, si se sabe; el cierre la deja libre. */
const closedDose = (medication: MedicationRow, { dueAt, updatedAt, status, dedupeKey }: DoseReminder, timeZone: string, key: string | null | undefined = dedupeKey): ClosedDose | undefined =>
  // Cuándo se CERRÓ, no cuándo se dio (`completedAt`): de eso depende la que se saltó el núcleo.
  dueAt && (status === "DONE" || status === "SKIPPED") ? { slot: slotOfReminder(medication.id, key, dueAt, timeZone), dueAt, at: updatedAt } : undefined;

/**
 * Pone al día lo que pasó con un recordatorio desde el NÚCLEO, con la medicación bloqueada: si sigue cerrado y
 * nadie había escrito su fila, la escribe y recupera la toma que el núcleo se saltó al cerrarla tarde. También
 * de una mascota que ya no está: lo dado, dado queda.
 */
export async function absorbClosedDose(source: PetsSource, { pet, medication }: { pet: PetRow; medication: MedicationRow }, reminderId: string, timeZone: string, key?: string): Promise<void> {
  await lockSeries(source.db);
  const reminder = await doseReminders(source.db, [medication.id]).where("id", "=", reminderId).executeTakeFirst();
  if (reminder && (await absorbDose(source, medication, reminder))) await settleDoses(source, pet, medication, timeZone, { closed: closedDose(medication, reminder, timeZone, key) });
}

export async function listDoses(ctx: HouseholdContext, input: In["medicationDoses"]["list"], _t: Translate): Promise<Out["medicationDoses"]["list"]> {
  requirePermission(ctx, "pets.health.read");
  const medication = await ctx.db.selectFrom("pets_medication").select("id").where("id", "=", input.medicationId).executeTakeFirst();
  if (!medication) throw notFound("Medicación");
  const rows = await keysetPage(doseQuery(ctx.db).where("medicationId", "=", medication.id), {
    table: "pets_medication_dose",
    orderBy: [{ column: "loggedAt", direction: "desc" }, { column: "id", direction: "desc" }],
    query: input as PageQuery,
  }).execute();
  return toPage(rows, input as PageQuery, (row) => toDose(ctx, row));
}

/**
 * Marca una toma. De una SIN CONFIRMAR, «dada» sin decir cuándo es a su hora prevista, no a la de ahora
 * (RF-MAS-46 f); con `asksTime` (MCP) hay que decirlo.
 */
export async function logDose(ctx: HouseholdContext, input: In["medicationDoses"]["create"], _t: Translate, { asksTime = false }: { asksTime?: boolean } = {}): Promise<Out["medicationDoses"]["create"]> {
  requirePermission(ctx, "pets.medication.logDose");
  if (input.id !== undefined && !isClientId(input.id)) throw invalid("id", "El identificador de cliente no es un cuid2");
  const at = input.scheduledAt == null ? null : new Date(input.scheduledAt);
  return ctx.db.transaction(async (tx) => {
    const locked = await lockMedication(tx, input.medicationId);
    if (!locked) throw notFound("Medicación");
    const { pet, medication } = locked;
    const source = sourceOf(ctx, tx);
    const { timezone } = ctx.household;

    if (input.id !== undefined) {
      const own = await doseQuery(tx).where("id", "=", input.id).executeTakeFirst();
      if (own) {
        if (own.medicationId !== medication.id || own.scheduledAt?.getTime() !== at?.getTime()) throw idReused();
        return { ...toDose(ctx, own), alreadyLogged: false };
      }
    }
    let isUnconfirmed = false;
    if (at !== null) {
      const known = await doseQuery(tx).where("medicationId", "=", medication.id).where("scheduledAt", "=", at).executeTakeFirst();
      if (known) return { ...toDose(ctx, known), alreadyLogged: true };
      await lockSeries(tx);
      const reminders = await doseReminders(tx, [medication.id]).where("dueAt", "=", at).orderBy("id").execute();
      // Otra persona la marcó desde los recordatorios y su evento aún no ha llegado: la suya es la primera.
      const elsewhere = reminders.find((row) => row.status === "DONE" || row.status === "SKIPPED");
      const absorbed = elsewhere && (await absorbDose(source, medication, elsewhere));
      if (elsewhere && absorbed) {
        await closeDosesAt(source, pet, medication, at, absorbed.status, timezone, { closed: closedDose(medication, elsewhere, timezone) });
        return { ...toDose(ctx, absorbed), alreadyLogged: true };
      }
      isUnconfirmed = reminders.some((row) => row.status === "UNCONFIRMED");
      if (reminders.length === 0 && !isPlannedDose(medication, at, timezone)) throw invalid("scheduledAt", "No hay ninguna toma prevista a esa hora");
      if (at.getTime() - ctx.now.getTime() > MAX_AHEAD_MS) throw invalid("scheduledAt", "Falta más de un día para esa toma");
      if (medication.status === "ACTIVE" && (await earlierDose(source, medication, at, timezone)) === "WAITING") throw invalid("scheduledAt", "Antes toca otra toma que aún no ha llegado");
    }
    const late = at !== null && isUnconfirmed && input.status === "GIVEN";
    if (late && input.loggedAt === undefined && asksTime) {
      throw new DoneAtRequiredError("Nadie la marcó a su hora: hay que decir cuándo se dio", { field: "loggedAt", scheduledAt: at.toISOString() });
    }
    if (late && input.loggedAt !== undefined && at.getTime() - Date.parse(input.loggedAt) > MAX_AHEAD_MS) throw invalid("loggedAt", "Es más de un día antes de su hora");
    const loggedAt = late && input.loggedAt === undefined ? at : doneAt(ctx, input.loggedAt);
    const row = await insertDose(source, medication, { id: input.id, scheduledAt: at, status: input.status, loggedAt, loggedByMemberId: ctx.member.id, notes: input.notes ?? null });
    // La mascota está bloqueada y no había fila: solo puede chocar el identificador del cliente.
    if (!row) throw idReused();
    if (at !== null) await closeDosesAt(source, pet, medication, at, row.status, timezone, { doneAt: row.loggedAt });
    return { ...toDose(ctx, row), alreadyLogged: false };
  });
}

export async function undoDose(ctx: HouseholdContext, input: In["medicationDoses"]["remove"], _t: Translate): Promise<Out["medicationDoses"]["remove"]> {
  requirePermission(ctx, "pets.medication.logDose");
  return ctx.db.transaction(async (tx) => {
    const found = await tx.selectFrom("pets_medication_dose").select("medicationId").where("id", "=", input.doseId).executeTakeFirst();
    const locked = found && (await lockMedication(tx, found.medicationId));
    const row = locked && (await doseQuery(tx).where("id", "=", input.doseId).forUpdate().executeTakeFirst());
    if (!locked || !row) throw notFound("Toma");
    if (!canUndoLog(ctx, "pets.medication.logDose", row.loggedByMemberId)) throw new ForbiddenError("Solo puedes deshacer lo que has marcado tú");
    await tx.deleteFrom("pets_medication_dose").where("id", "=", row.id).execute();
    if (row.scheduledAt !== null) {
      const { pet, medication } = locked;
      const source = sourceOf(ctx, tx);
      await lockSeries(tx);
      const closed = await doseReminders(tx, [row.medicationId]).where("status", "in", ["DONE", "SKIPPED"]).where("dueAt", "=", row.scheduledAt).orderBy("id").execute();
      // Siempre se deshace el cierre: si siguiera cerrado sin su fila, el repaso la volvería a escribir.
      for (const { id } of closed) await reopenFrom(source, id);
      if (!keepsDoses(pet, medication)) await cancelForFrom(source, refOf("medication", medication.id));
      else if (row.scheduledAt.getTime() > ctx.now.getTime()) {
        // Su hora aún no ha llegado: vuelve a ser la próxima, y avisará.
        const back = medication.status === "ACTIVE" && isSequential(medication, ctx.household.timezone) && isPlannedDose(medication, row.scheduledAt, ctx.household.timezone);
        if (back) await storeNext(tx, medication, row.scheduledAt);
        await settleDoses(source, pet, back ? { ...medication, nextDoseAt: row.scheduledAt } : medication, ctx.household.timezone);
      }
    }
    return { id: row.id, deleted: true as const };
  });
}
