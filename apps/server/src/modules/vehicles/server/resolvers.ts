import type { TenantDb } from "@/core/db";
import type { EntityResolver } from "@/core/kernel";

// Resolutores de entidades: título, subtítulo y ruta canónica de una `EntityRef`. Los registros de un
// vehículo devuelven su `href` completo; `/vehicles/go/…` queda para quien solo tiene la referencia.

export const resolveVehicles: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("vehicles.vehicle.read")) return [];
  const rows = await ctx.db.selectFrom("vehicles_vehicle").select(["id", "name", "plate"]).where("id", "in", ids).execute();
  return rows.map((row) => ({ id: row.id, title: row.name, ...(row.plate ? { subtitle: row.plate } : {}) }));
};

/** El cuentakilómetros de un vehículo se identifica por el vehículo: es el destino del aviso de lectura antigua. */
export const resolveOdometers: EntityResolver = async (ctx, ids) => (await resolveVehicles(ctx, ids)).map((item) => ({ ...item, href: ODOMETER_PATH(item.id) }));
const ODOMETER_PATH = (vehicleId: string) => `/vehicles/${vehicleId}/odometer?new=1`;

/** Pantalla de cada registro, relativa a `/h/{householdId}` (apartado 6). */
export const PATHS = {
  vehicle: (id: string) => `/vehicles/${id}`,
  refuel: (vehicleId: string, id: string) => `/vehicles/${vehicleId}/refuels/${id}`,
  servicePlan: (vehicleId: string, id: string) => `/vehicles/${vehicleId}/service-plans?plan=${id}`,
  serviceRecord: (vehicleId: string, id: string) => `/vehicles/${vehicleId}/service-records/${id}`,
  inspection: (vehicleId: string, id: string) => `/vehicles/${vehicleId}/inspections/${id}`,
  insurancePolicy: (vehicleId: string, id: string) => `/vehicles/${vehicleId}/insurance/${id}`,
  issue: (vehicleId: string, id: string) => `/vehicles/${vehicleId}/issues/${id}`,
  taxPayment: (vehicleId: string, id: string) => `/vehicles/${vehicleId}/taxes/${id}`,
  fine: (vehicleId: string, id: string) => `/vehicles/${vehicleId}/fines/${id}`,
  otherCost: (vehicleId: string, id: string) => `/vehicles/${vehicleId}/other-costs/${id}`,
} as const;

type Child = Exclude<keyof typeof PATHS, "vehicle">;
interface Found {
  id: string;
  vehicleId: string;
  vehicleName: string;
  /** Título propio; una inspección, una póliza o una multa no tienen: se conocen por su vehículo. */
  title: string | null;
}

/** Los registros de un tipo, con el nombre de su vehículo. */
export async function findChildren(db: TenantDb, type: Child, ids: readonly string[]): Promise<Found[]> {
  const list = [...ids];
  const vehicle = ["vehicles_vehicle.id as vehicleId", "vehicles_vehicle.name as vehicleName"] as const;
  switch (type) {
    case "refuel":
      return db.selectFrom("vehicles_refuel").innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_refuel.vehicleId").select(["vehicles_refuel.id", "vehicles_refuel.station as title", ...vehicle]).where("vehicles_refuel.id", "in", list).execute();
    case "servicePlan":
      return db.selectFrom("vehicles_service_plan").innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_service_plan.vehicleId").select(["vehicles_service_plan.id", "vehicles_service_plan.title", ...vehicle]).where("vehicles_service_plan.id", "in", list).execute();
    case "serviceRecord":
      return db.selectFrom("vehicles_service_record").innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_service_record.vehicleId").select(["vehicles_service_record.id", "vehicles_service_record.title", ...vehicle]).where("vehicles_service_record.id", "in", list).execute();
    case "inspection": {
      const rows = await db.selectFrom("vehicles_inspection").innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_inspection.vehicleId").select(["vehicles_inspection.id", ...vehicle]).where("vehicles_inspection.id", "in", list).execute();
      return rows.map((row) => ({ ...row, title: null }));
    }
    case "insurancePolicy": {
      const rows = await db.selectFrom("vehicles_insurance_policy").innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_insurance_policy.vehicleId").select(["vehicles_insurance_policy.id", ...vehicle]).where("vehicles_insurance_policy.id", "in", list).execute();
      return rows.map((row) => ({ ...row, title: null }));
    }
    case "issue":
      return db.selectFrom("vehicles_issue").innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_issue.vehicleId").select(["vehicles_issue.id", "vehicles_issue.title as title", ...vehicle]).where("vehicles_issue.id", "in", list).execute();
    case "taxPayment": {
      const rows = await db.selectFrom("vehicles_tax_payment").innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_tax_payment.vehicleId").select(["vehicles_tax_payment.id", "vehicles_tax_payment.year", ...vehicle]).where("vehicles_tax_payment.id", "in", list).execute();
      return rows.map(({ year, ...row }) => ({ ...row, title: String(year) }));
    }
    // La descripción de una multa puede ser delicada: se conoce por su vehículo.
    case "fine": {
      const rows = await db.selectFrom("vehicles_fine").innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_fine.vehicleId").select(["vehicles_fine.id", ...vehicle]).where("vehicles_fine.id", "in", list).execute();
      return rows.map((row) => ({ ...row, title: null }));
    }
    case "otherCost":
      return db.selectFrom("vehicles_other_cost").innerJoin("vehicles_vehicle", "vehicles_vehicle.id", "vehicles_other_cost.vehicleId").select(["vehicles_other_cost.id", "vehicles_other_cost.description as title", ...vehicle]).where("vehicles_other_cost.id", "in", list).execute();
  }
}

/** El tipo («Repostaje», «Seguro»…) lo pone el cliente: aquí no hay idioma. */
const resolveChildren =
  (type: Child): EntityResolver =>
  async (ctx, ids) => {
    if (ids.length === 0 || !ctx.can("vehicles.vehicle.read")) return [];
    return (await findChildren(ctx.db, type, ids)).map((row) => ({
      id: row.id,
      href: PATHS[type](row.vehicleId, row.id),
      ...(row.title === null ? { title: row.vehicleName } : { title: row.title, subtitle: row.vehicleName }),
    }));
  };

export const resolveRefuels = resolveChildren("refuel");
export const resolveServicePlans = resolveChildren("servicePlan");
export const resolveServiceRecords = resolveChildren("serviceRecord");
export const resolveInspections = resolveChildren("inspection");
export const resolvePolicies = resolveChildren("insurancePolicy");
export const resolveIssues = resolveChildren("issue");
export const resolveTaxPayments = resolveChildren("taxPayment");
export const resolveFines = resolveChildren("fine");
export const resolveOtherCosts = resolveChildren("otherCost");
