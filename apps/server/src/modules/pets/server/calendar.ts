import { CALENDAR_MAX_PROVIDER_ITEMS } from "@fogarr/core/kernel";
import { addToPlainDate, isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { CalendarProvider, HouseholdContext } from "@/core/kernel";
import { RESERVABLE_SERVICE_KINDS } from "@fogarr/module-pets/domain/enums";
import { refOf, todayOf } from "./common";
import { readSettings } from "./read-settings";

type Items = Awaited<ReturnType<CalendarProvider["list"]>>;
interface Range {
  from: string;
  to: string;
}
// Uno más del máximo: el núcleo lo recorta y dice que falta algo.
const LIMIT = CALENDAR_MAX_PROVIDER_ITEMS + 1;

/** Visitas hechas, vacunas y desparasitaciones. El título no dice cuál ni por qué: se ve al abrirla. */
async function doneItems(ctx: HouseholdContext, range: Range): Promise<Items> {
  const [visits, vaccinations, dewormings] = await Promise.all([
    ctx.db
      .selectFrom("pets_vet_visit")
      .innerJoin("pets_pet", "pets_pet.id", "pets_vet_visit.petId")
      .select(["pets_vet_visit.id", "pets_vet_visit.visitDate as date", "pets_vet_visit.startsAt", "pets_pet.name as pet"])
      .where("pets_vet_visit.status", "=", "COMPLETED")
      .where("pets_vet_visit.visitDate", ">=", range.from)
      .where("pets_vet_visit.visitDate", "<=", range.to)
      .orderBy("pets_vet_visit.visitDate")
      .orderBy("pets_vet_visit.id")
      .limit(LIMIT)
      .execute(),
    ctx.db
      .selectFrom("pets_vaccination")
      .innerJoin("pets_pet", "pets_pet.id", "pets_vaccination.petId")
      .select(["pets_vaccination.id", "pets_vaccination.administeredOn as date", "pets_pet.name as pet"])
      .where("pets_vaccination.administeredOn", ">=", range.from)
      .where("pets_vaccination.administeredOn", "<=", range.to)
      .orderBy("pets_vaccination.administeredOn")
      .orderBy("pets_vaccination.id")
      .limit(LIMIT)
      .execute(),
    ctx.db
      .selectFrom("pets_deworming")
      .innerJoin("pets_pet", "pets_pet.id", "pets_deworming.petId")
      .select(["pets_deworming.id", "pets_deworming.administeredOn as date", "pets_pet.name as pet"])
      .where("pets_deworming.administeredOn", ">=", range.from)
      .where("pets_deworming.administeredOn", "<=", range.to)
      .orderBy("pets_deworming.administeredOn")
      .orderBy("pets_deworming.id")
      .limit(LIMIT)
      .execute(),
  ]);
  const item = (type: "vetVisit" | "vaccination" | "deworming", row: { id: string; date: PlainDate; pet: string }) => ({
    id: `pets:${type}:${row.id}`,
    date: row.date,
    kind: `pets.${type}`,
    titleKey: `pets.calendar.${type}`,
    titleParams: { pet: row.pet },
    ref: refOf(type, row.id),
    done: true,
  });
  return [
    ...visits.map((row) => ({ ...item("vetVisit", row), ...(row.startsAt === null ? {} : { startsAt: row.startsAt.toISOString() }) })),
    ...vaccinations.map((row) => item("vaccination", row)),
    ...dewormings.map((row) => item("deworming", row)),
  ];
}

/** Cumpleaños de las mascotas de casa (RF-MAS-11), solo con fecha exacta. El del 29 de febrero, el 28 los años que no lo tienen. */
async function birthdays(ctx: HouseholdContext, range: Range): Promise<Items> {
  if (!(await readSettings(ctx.db)).birthdayReminders) return [];
  const pets = await ctx.db
    .selectFrom("pets_pet")
    .select((eb) => ["id", "name", eb.ref("birthDate").$notNull().as("birthDate")])
    .where("status", "in", ["ACTIVE", "LOST"])
    .where("birthDate", "is not", null)
    .where("isBirthDateApproximate", "=", false)
    .execute();
  const items: Items = [];
  for (let year = Number(range.from.slice(0, 4)); year <= Number(range.to.slice(0, 4)); year += 1) {
    for (const pet of pets) {
      const age = year - Number(pet.birthDate.slice(0, 4));
      const day = `${year}${pet.birthDate.slice(4)}`;
      const date = isPlainDate(day) ? day : (`${year}-02-28` as PlainDate);
      if (age < 1 || date < range.from || date > range.to) continue;
      items.push({ id: `pets:birthday:${pet.id}:${year}`, date, kind: "pets.birthday", icon: "Cake", titleKey: "pets.calendar.birthday", titleParams: { pet: pet.name, years: age }, ref: refOf("pet", pet.id) });
    }
  }
  return items;
}

/**
 * Servicios reservados y ya hechos (RF-MAS-112), sin los cancelados; una estancia, un elemento por día: la agenda no
 * tiene rangos sin hora. Solo su primer día cuenta como pendiente, para que los demás no llenen «Próximamente».
 */
async function serviceItems(ctx: HouseholdContext, range: Range): Promise<Items> {
  const today = todayOf(ctx);
  const services = await ctx.db
    .selectFrom("pets_service_record")
    .innerJoin("pets_pet", "pets_pet.id", "pets_service_record.petId")
    .select(["pets_service_record.id", "pets_service_record.kind", "pets_service_record.startDate", "pets_service_record.endDate", "pets_pet.name as pet"])
    .where("pets_service_record.kind", "in", [...RESERVABLE_SERVICE_KINDS])
    .where("pets_service_record.cancelledOn", "is", null)
    .where("pets_service_record.startDate", "<=", range.to)
    .where((eb) => eb.or([eb("pets_service_record.startDate", ">=", range.from), eb("pets_service_record.endDate", ">=", range.from)]))
    // Lo reservado para una mascota que ya no está no se enseña.
    .where((eb) => eb.or([eb("pets_service_record.startDate", "<=", today), eb("pets_pet.status", "in", ["ACTIVE", "LOST"])]))
    .orderBy("pets_service_record.startDate")
    .orderBy("pets_service_record.id")
    .limit(LIMIT)
    .execute();
  const items: Items = [];
  for (const { id, kind, startDate, endDate, pet } of services) {
    const last = endDate ?? startDate;
    for (let date = startDate < range.from ? (range.from as PlainDate) : startDate; date <= last && date <= range.to && items.length < LIMIT; date = addToPlainDate(date, { days: 1 })) {
      const done = date !== startDate || date < today;
      items.push({ id: `pets:serviceRecord:${id}:${date}`, date, kind: "pets.service", titleKey: `pets.calendar.service.${kind}`, titleParams: { pet }, ref: refOf("serviceRecord", id), ...(done ? { done } : {}) });
    }
  }
  return items;
}

/** Lo que Mascotas aporta a la agenda (apartado 8.4). Lo que vence y las citas ya salen solos: son recordatorios. */
export const petsCalendar: CalendarProvider = {
  async list(ctx, range) {
    if (!ctx.can("pets.pet.read")) return [];
    const items = (await Promise.all([ctx.can("pets.health.read") ? doneItems(ctx, range) : [], birthdays(ctx, range), ctx.can("pets.cost.read") ? serviceItems(ctx, range) : []])).flat();
    return items.sort((a, b) => ((a.date ?? "") < (b.date ?? "") ? -1 : (a.date ?? "") > (b.date ?? "") ? 1 : 0));
  },
};
