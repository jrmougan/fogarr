import { daysCovered, forecast, restockDay } from "@fogarr/module-pets/domain/supply-forecast";
import { isReminderDate } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { propose, proposeFrom, withdraw, type ProposeResult } from "@/core/list-proposals";
import type { HouseholdContext } from "@/core/kernel";
import { cancelForFrom } from "@/core/reminders";
import { changedFields, isCurrent, lockIfExists, petQuery, refOf, type PetRow, type PetsSource } from "./common";
import { activeCarers, declareReminder } from "./declare-reminder";
import { REMINDER, supplyKey } from "./reminder-keys";
import { hasCurrentPets } from "./routine-reminders";

// El estado de un suministro: cuándo se acaba, su aviso y su propuesta a la lista de la compra (RF-MAS-92 y
// RF-MAS-93).
//
// ORDEN DE BLOQUEO: contactos → mascota → suministro → compras y costes → PROPUESTA → series de
// recordatorios. Proponer y retirar anotan en la réplica y bloquean el hogar; el núcleo toma siempre el hogar
// antes que el turno de los recordatorios, así que aquí la propuesta va siempre antes que el aviso.

export const supplyQuery = (db: TenantDb) => db.selectFrom("pets_supply").selectAll();
export type SupplyRow = Awaited<ReturnType<ReturnType<typeof supplyQuery>["executeTakeFirstOrThrow"]>>;

/** Un suministro y su mascota (`null`: de todas), bloqueados; `null` si ya no existe. `alsoPetId`: otra mascota a la que se va a pasar. */
export async function lockSupply(tx: TenantDb, supplyId: string, alsoPetId?: string | null): Promise<{ supply: SupplyRow; pets: Map<string, PetRow> } | null> {
  await tx.selectFrom("core_contact").select("id").orderBy("id").forKeyShare().execute();
  const pets = new Map<string, PetRow>();
  for (;;) {
    const found = await tx.selectFrom("pets_supply").select("petId").where("id", "=", supplyId).executeTakeFirst();
    if (!found) return null;
    for (const id of [...new Set([found.petId, alsoPetId])].filter((value): value is string => typeof value === "string" && !pets.has(value)).sort()) {
      const pet = await lockIfExists(tx, id);
      if (pet) pets.set(id, pet);
    }
    const supply = await supplyQuery(tx).where("id", "=", supplyId).forUpdate().executeTakeFirst();
    if (!supply) return null;
    // Alguien lo pasó a otra mascota mientras se esperaba: se bloquea también esa.
    if (supply.petId === null || pets.has(supply.petId)) return { supply, pets };
  }
}

/** El día en que hay que avisar; `null` si no hay aviso: desactivado, `MANUAL` o sin compras. */
export function restockOnOf(supply: Pick<SupplyRow, "isActive" | "restockMode" | "estimatedRunOutDate" | "leadDays">): PlainDate | null {
  if (!supply.isActive || supply.restockMode === "MANUAL") return null;
  const day = restockDay(supply.estimatedRunOutDate, supply.leadDays);
  return day !== null && isReminderDate(day) ? day : null;
}

/** Recalcula lo que sale de TODAS sus compras, cada una con los días que cubría al apuntarla. */
export async function recalculate({ db: tx, now }: PetsSource, supply: SupplyRow): Promise<SupplyRow> {
  const purchases = await tx.selectFrom("pets_supply_purchase").select(["purchasedOn", "coverageDays"]).where("supplyId", "=", supply.id).orderBy("purchasedOn").orderBy("createdAt").orderBy("id").execute();
  const changes = changedFields(supply, forecast(supply.restockMode, purchases));
  if (Object.keys(changes).length === 0) return supply;
  return tx.updateTable("pets_supply").set({ ...changes, updatedAt: now }).where("id", "=", supply.id).returningAll().executeTakeFirstOrThrow();
}

/** Ha cambiado el envase, el consumo o el modo: la regla nueva vale para la ÚLTIMA compra, que es la que se está gastando. */
export async function applyRuleToLastPurchase({ db: tx, now }: PetsSource, supply: SupplyRow): Promise<void> {
  const last = await tx.selectFrom("pets_supply_purchase").select(["id", "packages"]).where("supplyId", "=", supply.id).orderBy("purchasedOn", "desc").orderBy("createdAt", "desc").orderBy("id", "desc").limit(1).executeTakeFirst();
  if (last) await tx.updateTable("pets_supply_purchase").set({ coverageDays: daysCovered(supply, last.packages), updatedAt: now }).where("id", "=", last.id).execute();
}

/** Lo de todas las mascotas no avisa ni se propone cuando no queda ninguna en casa. */
const isIdle = async (db: TenantDb, supply: SupplyRow): Promise<boolean> => supply.petId === null && !(await hasCurrentPets(db));

/** Empieza otro ciclo de compra: retira la propuesta que esperaba y permite volver a proponer. Antes que el aviso. */
export async function startCycle(source: PetsSource, supply: SupplyRow): Promise<SupplyRow> {
  await withdrawRestock(source, supply.id);
  if (supply.restockRequestedAt === null) return supply;
  return source.db.updateTable("pets_supply").set({ restockRequestedAt: null, updatedAt: source.now }).where("id", "=", supply.id).returningAll().executeTakeFirstOrThrow();
}

/** Deja su aviso como toca. Repetirlo no lo duplica ni resucita uno ya hecho de este ciclo. */
export async function declareRestock(source: PetsSource, supply: SupplyRow, pet: PetRow | null): Promise<void> {
  const dueDate = (await isIdle(source.db, supply)) ? null : restockOnOf(supply);
  if (dueDate === null) return cancelForFrom(source, refOf("supply", supply.id));
  await declareReminder(source, {
    ref: refOf("supply", supply.id),
    kind: REMINDER.supply,
    dedupeKey: supplyKey(supply.id),
    titleKey: "pets.reminder.supply",
    titleParams: { supply: supply.name },
    dueDate,
    leadTimes: [0],
    assigneeMemberIds: pet === null ? [] : await activeCarers(source.db, pet),
  });
}

// ---------------------------------------------------------------------------------------
// Propuestas a la lista de la compra. El suministro ya está bloqueado: el trabajo, el evento y el botón van
// uno detrás de otro, y `restockRequestedAt` dice si en este ciclo ya se propuso.

const proposalOf = (supply: SupplyRow) => ({ source: refOf("supply", supply.id), text: supply.name, dedupeKey: supplyKey(supply.id) });

async function noteRequested({ db: tx, now }: Pick<PetsSource, "db" | "now">, supply: SupplyRow, result: ProposeResult): Promise<void> {
  // Sin Listas no se ha propuesto nada: al activarla, el repaso lo hará.
  if (result.available && supply.restockRequestedAt === null) await tx.updateTable("pets_supply").set({ restockRequestedAt: now }).where("id", "=", supply.id).execute();
}

/** La propone el sistema, una vez por ciclo de compra aunque se descarte. */
export async function proposeOnce(source: PetsSource, supply: SupplyRow): Promise<void> {
  if (!supply.isActive || supply.restockRequestedAt !== null || (await isIdle(source.db, supply))) return;
  await noteRequested(source, supply, await proposeFrom(source, proposalOf(supply)));
}

/** La pide una persona: crea la propuesta o devuelve la que espera respuesta. */
export async function proposeNow(ctx: HouseholdContext, tx: TenantDb, supply: SupplyRow): Promise<ProposeResult> {
  const result = await propose(ctx, proposalOf(supply), { tx });
  await noteRequested({ db: tx, now: ctx.now }, supply, result);
  return result;
}

export const withdrawRestock = (source: PetsSource, supplyId: string): Promise<void> => withdraw(source, refOf("supply", supplyId));

/** Propuestas que esperan respuesta, por suministro. */
export async function pendingProposals(db: TenantDb, supplyIds: readonly string[]): Promise<Map<string, string>> {
  if (supplyIds.length === 0) return new Map();
  const rows = await db.selectFrom("core_list_proposal").select(["id", "sourceId"]).where("sourceModule", "=", "pets").where("sourceType", "=", "supply").where("sourceId", "in", [...supplyIds]).where("status", "=", "PENDING").execute();
  return new Map(rows.map((row) => [row.sourceId, row.id]));
}

/** Desactiva los que se dan (bloqueados) y retira sus propuestas y sus avisos. */
export async function stopSupplies(source: PetsSource, supplies: readonly SupplyRow[]): Promise<void> {
  const { db: tx, now } = source;
  const pending = await pendingProposals(tx, supplies.map((supply) => supply.id));
  for (const { id } of supplies) {
    // La que se retira aquí no la rechazó nadie: si el suministro vuelve, se propone otra vez.
    await tx.updateTable("pets_supply").set({ isActive: false, updatedAt: now, ...(pending.has(id) ? { restockRequestedAt: null } : {}) }).where("id", "=", id).execute();
    await withdrawRestock(source, id);
  }
  for (const { id } of supplies) await cancelForFrom(source, refOf("supply", id));
}

// ---------------------------------------------------------------------------------------
// Lo de una mascota, ya bloqueada

const activeOf = (db: TenantDb, petId: string) => supplyQuery(db).where("petId", "=", petId).where("isActive", "=", true).orderBy("id").execute();

/** Los de todas las mascotas, bloqueados: antes de tomar el turno de los recordatorios. */
export const lockSharedSupplies = (tx: TenantDb): Promise<SupplyRow[]> => supplyQuery(tx).where("petId", "is", null).where("isActive", "=", true).orderBy("id").forUpdate().execute();

/** Pone al día los avisos de los suministros de una mascota, que llevan a su responsable, y los de todas (`shared`, ya bloqueados), que vuelven con la primera en casa. */
export async function syncSuppliesOf(source: PetsSource, petId: string, shared: readonly SupplyRow[]): Promise<void> {
  for (const supply of shared) await declareRestock(source, supply, null);
  const supplies = await activeOf(source.db, petId);
  if (supplies.length === 0) return;
  const pet = await petQuery(source.db).where("id", "=", petId).executeTakeFirst();
  if (!pet || !isCurrent(pet)) return;
  for (const supply of supplies) await declareRestock(source, supply, pet);
}

/**
 * Si no queda en casa ninguna otra mascota, retira las propuestas de lo que es de todas. Devuelve los suministros
 * cuyo aviso hay que retirar DESPUÉS de todas las propuestas. Siguen activos: vuelven con la próxima mascota.
 */
export async function quietShared(source: PetsSource, leavingPetId: string): Promise<string[]> {
  if (await hasCurrentPets(source.db, leavingPetId)) return [];
  const supplies = await lockSharedSupplies(source.db);
  const pending = await pendingProposals(source.db, supplies.map((supply) => supply.id));
  // La que nadie rechazó se vuelve a proponer si vuelve a haber mascota.
  for (const supply of supplies) if (pending.has(supply.id)) await startCycle(source, supply);
  return supplies.map((supply) => supply.id);
}

/** La mascota deja de estar en casa: desactiva SUS suministros y retira sus avisos y propuestas. Antes de tomar el turno de los recordatorios. */
export async function stopSuppliesOf(source: PetsSource, petId: string): Promise<void> {
  const quiet = await quietShared(source, petId);
  await stopSupplies(source, await activeOf(source.db, petId));
  for (const id of quiet) await cancelForFrom(source, refOf("supply", id));
}

/**
 * El aviso de reposición se dio por hecho desde el núcleo: propone la compra si no se había propuesto
 * (RF-MAS-93). Omitirlo no propone nada. Si entretanto se compró, el recordatorio cerrado ya no lleva la clave:
 * es de otro ciclo.
 */
export async function onSupplyReminder(source: PetsSource, supplyId: string, reminderId: string): Promise<void> {
  const locked = await lockSupply(source.db, supplyId);
  if (!locked) return;
  const done = await source.db.selectFrom("core_reminder").select("id").where("id", "=", reminderId).where("dedupeKey", "=", supplyKey(supplyId)).where("status", "=", "DONE").executeTakeFirst();
  if (done) await proposeOnce(source, locked.supply);
}
