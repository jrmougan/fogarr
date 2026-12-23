import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { emitFrom } from "@/core/events";
import { isCurrent, lockIfExists, refOf, timezoneOf, type PetRow, type PetsSource } from "./common";
import { activeCarers, closeReminder, declareReminder } from "./declare-reminder";
import { policyKey, REMINDER } from "./reminder-keys";

// Avisos de renovación de las pólizas (RF-MAS-71). Una póliza cubre a varias mascotas, así que su aviso no es
// de ninguna: `settlePolicy` lo deja como debe estar mirando la póliza y a quién cubre, y sin cambios no
// escribe nada.
//
// BLOQUEOS: todas sus mascotas, por id → la póliza → recordatorios. `lockCare` bloquea también las pólizas de
// una mascota antes de pedir el turno de los recordatorios.

export const policyQuery = (db: TenantDb) => db.selectFrom("pets_insurance_policy").selectAll();
export type PolicyRow = Awaited<ReturnType<ReturnType<typeof policyQuery>["executeTakeFirstOrThrow"]>>;

export const coveredPetIds = async (db: TenantDb, policyId: string): Promise<string[]> =>
  (await db.selectFrom("pets_insurance_policy_pet").select("petId").where("policyId", "=", policyId).orderBy("petId").execute()).map((row) => row.petId);

export interface LockedPolicy {
  policy: PolicyRow;
  /** Las que cubre ahora. */
  petIds: string[];
  /** Las bloqueadas: las que cubre y las de `alsoPetIds` que existen. */
  pets: Map<string, PetRow>;
}

/** Una póliza y sus mascotas, bloqueadas; `null` si ya no existe. `alsoPetIds`: otras a las que va a cubrir. */
export async function lockPolicy(tx: TenantDb, policyId: string, alsoPetIds: readonly string[] = []): Promise<LockedPolicy | null> {
  const pets = new Map<string, PetRow>();
  for (;;) {
    const wanted = new Set([...(await coveredPetIds(tx, policyId)), ...alsoPetIds]);
    for (const id of [...wanted].filter((value) => !pets.has(value)).sort()) {
      const pet = await lockIfExists(tx, id);
      if (pet) pets.set(id, pet);
    }
    const policy = await policyQuery(tx).where("id", "=", policyId).forUpdate().executeTakeFirst();
    if (!policy) return null;
    const petIds = await coveredPetIds(tx, policyId);
    // Alguien le añadió otra mascota mientras se esperaba: se bloquea también esa.
    if (petIds.every((id) => pets.has(id))) return { policy, petIds, pets };
  }
}

/** Una póliza de varias mascotas se cuenta sin nombrarlas; nunca con la aseguradora ni el número. */
export const emitPolicy = (source: PetsSource, verb: "created" | "updated", policyId: string, pets: ReadonlyArray<Pick<PetRow, "id" | "name">>): Promise<void> =>
  emitFrom(source, `pets.insurancePolicy.${verb}`, { policyId, petIds: pets.map((pet) => pet.id) }, {
    ref: refOf("insurancePolicy", policyId),
    ...(pets.length === 1 ? { summaryParams: { pet: pets[0]?.name ?? "" } } : { summaryKey: `pets.activity.sharedInsurancePolicy.${verb}` }),
  });

/**
 * Deja una póliza bloqueada y su aviso como deben estar:
 * - si se renueva sola y su aviso se dio por hecho, avanza un año. Lo dice el aviso de ESA fecha, así que
 *   repetirlo, o que alguien la haya renovado antes, no la mueve otra vez;
 * - si no se renueva sola y su fecha ha pasado, queda vencida;
 * - avisa mientras esté vigente y cubra a alguna mascota de casa.
 */
export async function settlePolicy(source: PetsSource, policyId: string): Promise<void> {
  const { db: tx, now } = source;
  const policy = await policyQuery(tx).where("id", "=", policyId).executeTakeFirst();
  if (!policy) return;
  const key = policyKey(policy.id);
  const pets = await tx.selectFrom("pets_pet").selectAll().where("id", "in", (eb) => eb.selectFrom("pets_insurance_policy_pet").select("petId").where("policyId", "=", policy.id)).orderBy("id").execute();
  let { status, renewalDate } = policy;

  if (status === "ACTIVE" && renewalDate !== null) {
    if (policy.autoRenews) {
      const done = await tx.selectFrom("core_reminder").select("id").where("dedupeKey", "=", key).where("status", "=", "DONE").where("dueDate", "=", renewalDate).executeTakeFirst();
      if (done) renewalDate = addToPlainDate(renewalDate, { years: 1 });
    } else if (renewalDate < todayIn(await timezoneOf(tx), now)) status = "EXPIRED";
  }
  if (status !== policy.status || renewalDate !== policy.renewalDate) {
    await tx.updateTable("pets_insurance_policy").set({ status, renewalDate, updatedAt: now }).where("id", "=", policy.id).execute();
    await emitPolicy(source, "updated", policy.id, pets);
  }

  const current = pets.filter(isCurrent);
  if (status !== "ACTIVE" || renewalDate === null || current.length === 0) {
    await closeReminder(source, key, null);
    return;
  }
  // Sus responsables; si alguna mascota no tiene, todos.
  const carers = await Promise.all(current.map((pet) => activeCarers(tx, pet)));
  await declareReminder(source, {
    ref: refOf("insurancePolicy", policy.id),
    kind: REMINDER.policy,
    dedupeKey: key,
    titleKey: "pets.reminder.insurance",
    titleParams: { insurer: policy.insurerName },
    dueDate: renewalDate,
    leadTimes: [30 * 1_440, 7 * 1_440],
    assigneeMemberIds: carers.some((ids) => ids.length === 0) ? [] : [...new Set(carers.flat())].sort(),
  });
}

/** Pone al día los avisos de renovación de las pólizas que cubren a una mascota. */
export async function syncPoliciesOf(source: PetsSource, petId: string): Promise<void> {
  const links = await source.db.selectFrom("pets_insurance_policy_pet").select("policyId").where("petId", "=", petId).orderBy("policyId").execute();
  for (const { policyId } of links) await settlePolicy(source, policyId);
}

/** La mascota deja de estar en casa: retira el aviso de las pólizas que ya no cubren a ninguna de casa. */
export const stopPoliciesOf = syncPoliciesOf;

/** El aviso de una póliza se dio por hecho desde el núcleo (RF-MAS-71). Omitido, no cambia nada. */
export async function onPolicyReminder(source: PetsSource, policyId: string, _reminderId: string): Promise<void> {
  if (await lockPolicy(source.db, policyId)) await settlePolicy(source, policyId);
}
