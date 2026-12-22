import type { Page, PageQuery } from "@fogarr/core/contract";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { listCareTasks } from "./care-tasks.service";
import { todayOf } from "./common";
import type { In, Out } from "./contract-types";
import { listDewormings } from "./dewormings.service";
import { getDiet } from "./diets.service";
import { listMedications } from "./medications.service";
import { getPet } from "./pets.service";
import { listVaccinations } from "./vaccinations.service";

// Lo que se imprime para enseñárselo a otra persona (RF-MAS-23 y RF-MAS-122). Nunca lleva costes.

const PAGE = 100;
/** Más no caben en un papel que alguien vaya a leer. */
const MAX_ROWS = 500;

/** Todas las páginas de una lista, hasta el máximo. */
async function all<T>(load: (query: PageQuery) => Promise<Page<T>>): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<T> = await load({ limit: PAGE, ...(cursor === null ? {} : { cursor }) });
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null && items.length < MAX_ROWS);
  return { items, truncated: cursor !== null };
}

/** La cartilla: identificación, vacunas, desparasitaciones y tratamientos vigentes. */
export async function getHealthRecord(ctx: HouseholdContext, input: In["pets"]["healthRecord"], t: Translate): Promise<Out["pets"]["healthRecord"]> {
  requirePermission(ctx, "pets.health.read");
  const pet = await getPet(ctx, input, t);
  const of = { householdId: ctx.householdId, petId: pet.id };
  const [vaccinations, dewormings, active, paused] = await Promise.all([
    all((query) => listVaccinations(ctx, { ...of, ...query }, t)),
    all((query) => listDewormings(ctx, { ...of, ...query }, t)),
    all((query) => listMedications(ctx, { ...of, ...query, status: "ACTIVE" }, t)),
    all((query) => listMedications(ctx, { ...of, ...query, status: "PAUSED" }, t)),
  ]);
  return {
    pet,
    vaccinations: vaccinations.items,
    dewormings: dewormings.items,
    medications: [...active.items, ...paused.items],
    truncated: [vaccinations, dewormings, active, paused].some((list) => list.truncated),
  };
}

/** La dieta que come hoy. */
async function currentDiet(ctx: HouseholdContext, petId: string, t: Translate): Promise<Out["pets"]["careSheet"]["diet"]> {
  const today = todayOf(ctx);
  const row = await ctx.db
    .selectFrom("pets_diet")
    .select("id")
    .where("petId", "=", petId)
    .where("startDate", "<=", today)
    .where((eb) => eb.or([eb("endDate", "is", null), eb("endDate", ">=", today)]))
    .orderBy("startDate", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  return row ? getDiet(ctx, { householdId: ctx.householdId, dietId: row.id }, t) : null;
}

/** La ficha para quien la cuida unos días. Lo que el miembro no puede ver no sale. */
export async function getCareSheet(ctx: HouseholdContext, input: In["pets"]["careSheet"], t: Translate): Promise<Out["pets"]["careSheet"]> {
  requirePermission(ctx, "pets.pet.read");
  const pet = await getPet(ctx, input, t);
  const { householdId } = ctx;
  const [diet, tasks, medications, insurance] = await Promise.all([
    currentDiet(ctx, pet.id, t),
    ctx.can("pets.care.read") ? all((query) => listCareTasks(ctx, { householdId, ...query }, t)) : { items: [] },
    ctx.can("pets.health.read") ? all((query) => listMedications(ctx, { householdId, petId: pet.id, status: "ACTIVE", ...query }, t)) : { items: [] },
    ctx.can("pets.insurance.read")
      ? ctx.db
          .selectFrom("pets_insurance_policy")
          .select(["insurerName", "policyNumber", "claimsPhone"])
          .where("status", "=", "ACTIVE")
          .where("id", "in", (eb) => eb.selectFrom("pets_insurance_policy_pet").select("policyId").where("petId", "=", pet.id))
          .orderBy("insurerName")
          .orderBy("id")
          .execute()
      : [],
  ]);
  // También las rutinas de todas las mascotas.
  return { pet, diet, careTasks: tasks.items.filter((task) => task.isActive && (task.petId === null || task.petId === pet.id)), medications: medications.items, insurance };
}
