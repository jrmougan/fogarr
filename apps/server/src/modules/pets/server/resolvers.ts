import type { TenantDb } from "@/core/db";
import type { EntityResolver, HouseholdContext } from "@/core/kernel";

// Resolutores de entidades: título, subtítulo y ruta canónica de una `EntityRef`. Los registros devuelven
// su `href` completo; `/pets/go/…` queda para quien solo tiene la referencia.

/** Pantalla de cada registro, relativa a `/h/{householdId}` (apartado 6). `petId` es nulo en una rutina de todas. */
export const PATHS = {
  pet: (petId: string) => `/pets/${petId}`,
  vetVisit: (_petId: string | null, id: string) => `/pets/visits/${id}`,
  medication: (_petId: string | null, id: string) => `/pets/medications/${id}`,
  carePlan: (petId: string | null, id: string) => `/pets/${petId}?tab=health&carePlan=${id}`,
  vaccination: (petId: string | null, id: string) => `/pets/${petId}?tab=health&record=${id}`,
  deworming: (petId: string | null, id: string) => `/pets/${petId}?tab=health&record=${id}`,
  careTask: (_petId: string | null, id: string) => `/pets?careTask=${id}`,
} as const;

export type PetsChild = Exclude<keyof typeof PATHS, "pet">;
export const isChild = (type: string): type is PetsChild => type !== "pet" && Object.hasOwn(PATHS, type);
/** Las rutinas las ve quien ve los cuidados; lo demás son datos de salud. */
export const canReadChild = (ctx: HouseholdContext, type: PetsChild): boolean => ctx.can(type === "careTask" ? "pets.care.read" : "pets.health.read");

interface Found {
  id: string;
  petId: string | null;
  petName: string | null;
  /** Título propio. Una visita y una desparasitación se conocen por su mascota: ni el motivo ni el producto salen de aquí. */
  title: string | null;
}

/** Los registros de un tipo, con el nombre de su mascota. */
export async function findChildren(db: TenantDb, type: PetsChild, ids: readonly string[]): Promise<Found[]> {
  const list = [...ids];
  const pet = ["pets_pet.id as petId", "pets_pet.name as petName"] as const;
  switch (type) {
    case "vetVisit": {
      const rows = await db.selectFrom("pets_vet_visit").innerJoin("pets_pet", "pets_pet.id", "pets_vet_visit.petId").select(["pets_vet_visit.id", ...pet]).where("pets_vet_visit.id", "in", list).execute();
      return rows.map((row) => ({ ...row, title: null }));
    }
    case "deworming": {
      const rows = await db.selectFrom("pets_deworming").innerJoin("pets_pet", "pets_pet.id", "pets_deworming.petId").select(["pets_deworming.id", ...pet]).where("pets_deworming.id", "in", list).execute();
      return rows.map((row) => ({ ...row, title: null }));
    }
    case "medication":
      return db.selectFrom("pets_medication").innerJoin("pets_pet", "pets_pet.id", "pets_medication.petId").select(["pets_medication.id", "pets_medication.name as title", ...pet]).where("pets_medication.id", "in", list).execute();
    case "carePlan":
      return db.selectFrom("pets_care_plan").innerJoin("pets_pet", "pets_pet.id", "pets_care_plan.petId").select(["pets_care_plan.id", "pets_care_plan.name as title", ...pet]).where("pets_care_plan.id", "in", list).execute();
    case "vaccination":
      return db.selectFrom("pets_vaccination").innerJoin("pets_pet", "pets_pet.id", "pets_vaccination.petId").select(["pets_vaccination.id", "pets_vaccination.name as title", ...pet]).where("pets_vaccination.id", "in", list).execute();
    case "careTask":
      return db.selectFrom("pets_care_task").leftJoin("pets_pet", "pets_pet.id", "pets_care_task.petId").select(["pets_care_task.id", "pets_care_task.title", ...pet]).where("pets_care_task.id", "in", list).execute();
  }
}

export const resolvePets: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("pets.pet.read")) return [];
  const rows = await ctx.db.selectFrom("pets_pet").select(["id", "name", "breed"]).where("id", "in", ids).execute();
  return rows.map((row) => ({ id: row.id, title: row.name, ...(row.breed ? { subtitle: row.breed } : {}) }));
};

/** El tipo («Visita», «Pauta»…) lo pone el cliente: aquí no hay idioma. */
const resolveChildren =
  (type: PetsChild): EntityResolver =>
  async (ctx, ids) => {
    if (ids.length === 0 || !canReadChild(ctx, type)) return [];
    return (await findChildren(ctx.db, type, ids)).map((row) => ({
      id: row.id,
      href: PATHS[type](row.petId, row.id),
      ...(row.title === null ? { title: row.petName ?? "" } : { title: row.title, ...(row.petName === null ? {} : { subtitle: row.petName }) }),
    }));
  };

export const resolveVisits = resolveChildren("vetVisit");
export const resolveMedications = resolveChildren("medication");
export const resolveCarePlans = resolveChildren("carePlan");
export const resolveVaccinations = resolveChildren("vaccination");
export const resolveDewormings = resolveChildren("deworming");
export const resolveCareTasks = resolveChildren("careTask");
