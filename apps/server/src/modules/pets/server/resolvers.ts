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
  insurancePolicy: (_petId: string | null, id: string) => `/pets/insurance?policy=${id}`,
  supply: (_petId: string | null, id: string) => `/pets/supplies?supply=${id}`,
  /** `id` es el del SUMINISTRO. */
  supplyPurchase: (_petId: string | null, id: string) => `/pets/supplies?supply=${id}`,
  /** Sin mascota, la póliza que se pagó: la pone quien conoce el registro. */
  serviceRecord: (petId: string | null, id: string) => (petId === null ? "/pets/insurance" : `/pets/${petId}?tab=costs&record=${id}`),
} as const;

export type PetsChild = Exclude<keyof typeof PATHS, "pet">;
export const isChild = (type: string): type is PetsChild => type !== "pet" && Object.hasOwn(PATHS, type);
/** Las rutinas las ve quien ve los cuidados; lo demás son datos de salud. */
const READ_PERMISSION: Partial<Record<PetsChild, string>> = { careTask: "pets.care.read", insurancePolicy: "pets.insurance.read", supply: "pets.supply.read", supplyPurchase: "pets.cost.read", serviceRecord: "pets.cost.read" };
export const canReadChild = (ctx: HouseholdContext, type: PetsChild): boolean => ctx.can(READ_PERMISSION[type] ?? "pets.health.read");

interface Found {
  id: string;
  petId: string | null;
  petName: string | null;
  /** Título propio. Una visita y una desparasitación se conocen por su mascota: ni el motivo ni el producto salen de aquí. */
  title: string | null;
  /** Si la pantalla no sale de su mascota y su id: la suya. */
  path?: string;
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
    case "insurancePolicy": {
      const rows = await db.selectFrom("pets_insurance_policy").select(["id", "insurerName as title"]).where("id", "in", list).execute();
      return rows.map((row) => ({ ...row, petId: null, petName: null }));
    }
    case "supply":
      return db.selectFrom("pets_supply").leftJoin("pets_pet", "pets_pet.id", "pets_supply.petId").select(["pets_supply.id", "pets_supply.name as title", ...pet]).where("pets_supply.id", "in", list).execute();
    case "supplyPurchase": {
      const rows = await db
        .selectFrom("pets_supply_purchase")
        .innerJoin("pets_supply", "pets_supply.id", "pets_supply_purchase.supplyId")
        .leftJoin("pets_pet", "pets_pet.id", "pets_supply.petId")
        .select(["pets_supply_purchase.id", "pets_supply.id as supplyId", "pets_supply.name as title", ...pet])
        .where("pets_supply_purchase.id", "in", list)
        .execute();
      return rows.map(({ supplyId, ...row }) => ({ ...row, path: PATHS.supplyPurchase(row.petId, supplyId) }));
    }
    case "serviceRecord": {
      const rows = await db
        .selectFrom("pets_service_record")
        .leftJoin("pets_pet", "pets_pet.id", "pets_service_record.petId")
        .select(["pets_service_record.id", "pets_service_record.policyId", "pets_service_record.title", ...pet])
        .where("pets_service_record.id", "in", list)
        .execute();
      return rows.map(({ policyId, ...row }) => ({ ...row, ...(row.petId === null && policyId !== null ? { path: PATHS.insurancePolicy(null, policyId) } : {}) }));
    }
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
      href: row.path ?? PATHS[type](row.petId, row.id),
      ...(row.title === null ? { title: row.petName ?? "" } : { title: row.title, ...(row.petName === null ? {} : { subtitle: row.petName }) }),
    }));
  };

export const resolveVisits = resolveChildren("vetVisit");
export const resolveMedications = resolveChildren("medication");
export const resolveCarePlans = resolveChildren("carePlan");
export const resolveVaccinations = resolveChildren("vaccination");
export const resolveDewormings = resolveChildren("deworming");
export const resolveCareTasks = resolveChildren("careTask");
export const resolvePolicies = resolveChildren("insurancePolicy");
export const resolveSupplies = resolveChildren("supply");
export const resolvePurchases = resolveChildren("supplyPurchase");
export const resolveServices = resolveChildren("serviceRecord");
