import { dosesOn } from "@fogarr/module-pets/domain/medication-schedule";
import type { PetCarePlanKind } from "@fogarr/module-pets/domain/enums";
import type { UpcomingItem } from "@fogarr/module-pets/domain/types";
import { NotFoundError, ValidationError } from "@fogarr/core/kernel";
import { toPlainTime, zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { normalizeText } from "@fogarr/core/lib/text";
import { createContact, listContacts } from "@/core/contacts";
import type { HouseholdContext } from "@/core/kernel";
import { careTaskQuery, type CareTaskRow } from "../server/routine-reminders";
import { isCurrent, petQuery } from "../server/common";
import { doseReminders, medicationQuery, type MedicationRow } from "../server/dose-reminders";
import { notFound } from "../server/errors";
import { fitsPlan } from "../server/health-support";
import { supplyQuery, type SupplyRow } from "../server/supply-reminders";

// Un agente conoce las cosas por su nombre: aquí se encuentra de cuál habla. Nunca se elige por él entre
// varias.

const MAX_CANDIDATES = 10;

/** Por id, entre todas; por nombre, solo entre las que valen: la que coincide entera gana a las que lo contienen. */
function pick<T extends { id: string }>(rows: readonly T[], given: string, options: { field: string; what: string; many: string; name: (row: T) => string; usable: (row: T) => boolean; describe: (row: T) => object }): T {
  const byId = rows.find((row) => row.id === given);
  if (byId) return byId;
  const wanted = normalizeText(given);
  const usable = rows.filter(options.usable);
  const exact = usable.filter((row) => normalizeText(options.name(row)) === wanted);
  const found = exact.length > 0 ? exact : usable.filter((row) => normalizeText(options.name(row)).includes(wanted));
  if (found.length === 0) throw notFound(options.what);
  if (found.length > 1) throw new ValidationError(options.many, { field: options.field, candidates: found.slice(0, MAX_CANDIDATES).map(options.describe) });
  return found[0] as T;
}

/** La mascota por su id o su nombre. Las que ya no están, solo por id. */
export async function findPet(ctx: HouseholdContext, given: string): Promise<string> {
  return pick(await petQuery(ctx.db).orderBy("name").orderBy("id").execute(), given, {
    field: "pet",
    what: "Mascota",
    many: "Hay varias mascotas que coinciden: repite con el id de una",
    name: (row) => row.name,
    usable: isCurrent,
    describe: ({ id, name, speciesKey }) => ({ id, name, speciesKey }),
  }).id;
}

const petNames = async (ctx: HouseholdContext) => new Map((await petQuery(ctx.db).execute()).map((row) => [row.id, row.name]));

/** La medicación por su id o su nombre. Las terminadas, solo por id. */
export async function findMedication(ctx: HouseholdContext, given: string, pet: string | undefined): Promise<MedicationRow> {
  const petId = pet === undefined ? null : await findPet(ctx, pet);
  let query = medicationQuery(ctx.db);
  if (petId !== null) query = query.where("petId", "=", petId);
  const names = await petNames(ctx);
  return pick(await query.orderBy("name").orderBy("id").execute(), given, {
    field: "medication",
    what: "Medicación",
    many: "Hay varias medicaciones que coinciden: repite con el id de una",
    name: (row) => row.name,
    usable: (row) => row.status === "ACTIVE" || row.status === "PAUSED",
    describe: (row) => ({ id: row.id, name: row.name, pet: names.get(row.petId) }),
  });
}

/** La rutina por su id o su título. Con `pet`, las de ella y las de todas. */
export async function findRoutine(ctx: HouseholdContext, given: string, pet: string | undefined): Promise<CareTaskRow> {
  const petId = pet === undefined ? null : await findPet(ctx, pet);
  const names = await petNames(ctx);
  const rows = (await careTaskQuery(ctx.db).orderBy("title").orderBy("id").execute()).filter((row) => petId === null || row.petId === null || row.petId === petId);
  return pick(rows, given, {
    field: "routine",
    what: "Rutina",
    many: "Hay varias rutinas que coinciden: repite con el id de una",
    name: (row) => row.title,
    usable: (row) => row.isActive,
    describe: (row) => ({ id: row.id, title: row.title, pet: row.petId === null ? null : names.get(row.petId), timesOfDay: row.timesOfDay }),
  });
}

/** El suministro por su id o su nombre. Con `pet`, los de ella y los de todas. Los desactivados, solo por id. */
export async function findSupply(ctx: HouseholdContext, given: string, pet: string | undefined): Promise<SupplyRow> {
  const petId = pet === undefined ? null : await findPet(ctx, pet);
  const names = await petNames(ctx);
  const rows = (await supplyQuery(ctx.db).orderBy("name").orderBy("id").execute()).filter((row) => petId === null || row.petId === null || row.petId === petId);
  const describe = (row: SupplyRow) => ({ id: row.id, name: row.name, brand: row.brand, pet: row.petId === null ? null : names.get(row.petId) });
  const usable = rows.filter((row) => row.isActive);
  // Se dice «pienso» y se llama por su marca: como ninguna herramienta los lista, el error dice cuáles hay.
  if (!rows.some((row) => row.id === given) && !usable.some((row) => normalizeText(row.name).includes(normalizeText(given)))) {
    throw new NotFoundError("Suministro: no existe en este hogar", { field: "supply", candidates: usable.slice(0, MAX_CANDIDATES).map(describe) });
  }
  return pick(rows, given, {
    field: "supply",
    what: "Suministro",
    many: "Hay varios suministros que coinciden: repite con el id de uno",
    name: (row) => row.name,
    usable: (row) => row.isActive,
    describe,
  });
}

/** Una visita de esa mascota, por su id; de otra, 404 como una inventada. */
export async function assertVisitOf(ctx: HouseholdContext, petId: string, visitId: string): Promise<void> {
  const row = await ctx.db.selectFrom("pets_vet_visit").select("id").where("id", "=", visitId).where("petId", "=", petId).executeTakeFirst();
  if (!row) throw notFound("Visita");
}

/** Las herramientas que registran lo que cumple una pauta de ese tipo. */
export const recordToolsFor = (kind: PetCarePlanKind): string[] => [
  ...(fitsPlan("VACCINATION", kind) ? ["pets_record_vaccination"] : []),
  ...(fitsPlan("BOTH", kind) ? ["pets_record_deworming"] : []),
  ...(fitsPlan("VISIT", kind) ? ["pets_record_vet_visit"] : []),
];

/** A cada próximo cuidado, el id que pide la herramienta que lo cierra y, en pautas, citas y compras, cuál es (`recordWith`). */
export async function withRecordTools(ctx: HouseholdContext, items: readonly UpcomingItem[]) {
  // El id de un próximo cuidado es `<tipo>:<id de lo suyo>`.
  const idOf = (item: UpcomingItem) => item.id.slice(item.id.indexOf(":") + 1);
  const planIds = items.filter((item) => item.kind === "CARE_PLAN").map(idOf);
  const kinds = new Map(planIds.length === 0 ? [] : (await ctx.db.selectFrom("pets_care_plan").select(["id", "kind"]).where("id", "in", planIds).execute()).map((row) => [row.id, row.kind]));
  return items.map((item) => {
    const id = idOf(item);
    const kind = kinds.get(id);
    if (item.kind === "CARE_PLAN" && kind) return { ...item, carePlanId: id, recordWith: recordToolsFor(kind) };
    if (item.kind === "VISIT") return { ...item, visitId: id, recordWith: ["pets_record_vet_visit"] };
    if (item.kind === "RESTOCK") return { ...item, supplyId: id, recordWith: ["pets_record_supply_purchase"] };
    return item;
  });
}

/**
 * El instante de la toma de la que se habla. Sin hora no se adivina cuál es, aunque solo falte una por marcar:
 * podría ser la de la noche. Se devuelven las del día.
 */
export async function doseInstant(ctx: HouseholdContext, medication: MedicationRow, date: PlainDate, time: string | undefined): Promise<string> {
  const { timezone } = ctx.household;
  if (time !== undefined) return zonedInstant(date, time, timezone).toISOString();
  const [from, to] = [zonedInstant(date, "00:00", timezone), zonedInstant(date, "23:59", timezone)];
  const reminders = await doseReminders(ctx.db, [medication.id]).where("dueAt", ">=", from).where("dueAt", "<=", to).execute();
  const times = [...dosesOn(medication, date, timezone), ...reminders.flatMap((row) => row.dueAt ?? [])].map((at) => toPlainTime(at, timezone));
  throw new ValidationError("Indica a qué hora tocaba la toma (time), o unscheduled: true si es una de más", { field: "time", candidates: [...new Set(times)].sort() });
}

const VET_KINDS: readonly string[] = ["vetClinic", "vetEmergency"];

/**
 * Ejecuta `write` con el id de la clínica dada por su nombre o por su id, en una transacción: si el registro
 * falla, no queda un contacto suelto. Con varias, devuelve las candidatas; sin ninguna, la crea.
 */
export async function withVet<T>(ctx: HouseholdContext, given: { name: string | undefined; id: string | undefined }, write: (ctx: HouseholdContext, contactId: string | undefined) => Promise<T>): Promise<T> {
  const { name, id } = given;
  if (name === undefined) return write(ctx, id);
  if (id !== undefined) throw new ValidationError("Envía vet o vetContactId, no los dos", { field: "vet" });
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    await tx.lockKey("pets.vetByName");
    const { items } = await listContacts(inside, { q: name, limit: 100 });
    const wanted = normalizeText(name);
    const exact = items.filter((contact) => normalizeText(contact.name) === wanted);
    const found = exact.length > 0 ? exact : items.filter((contact) => contact.kinds.some((kind) => VET_KINDS.includes(kind)));
    if (found.length > 1) {
      throw new ValidationError("Hay varias clínicas que coinciden: repite con el vetContactId de una", { field: "vet", candidates: found.slice(0, MAX_CANDIDATES).map(({ id: own, name: called, address, phone }) => ({ id: own, name: called, address, phone })) });
    }
    return write(inside, found[0]?.id ?? (await createContact(inside, { name, kinds: ["vetClinic"] })).id);
  });
}
