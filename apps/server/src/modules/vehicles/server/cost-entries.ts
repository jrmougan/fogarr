import { serviceCostCategory } from "@fogarr/module-vehicles/domain/costs";
import type { CostEntry, VehicleCostCategory } from "@fogarr/module-vehicles/domain/types";
import { isAllocatedCost } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { listCostsBySubject } from "@/core/costs";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { refOf } from "./common";
import type { CostableEntity } from "./cost-link";
import { readSettings } from "./read-settings";
import { PATHS } from "./resolvers";

/** Días incluidos; `null`, sin límite por ese lado. */
export interface CostPeriod {
  from: PlainDate | null;
  to: PlainDate | null;
}

/**
 * Los registros con coste de un vehículo, del más reciente al más antiguo: la ÚNICA fuente del desglose
 * (RF-VEH-41), del coste total (RF-VEH-40) y del CSV (RF-VEH-43). Cada uno cuenta en SU fecha (el seguro,
 * el impuesto y la multa, en la de pago; sin pagar no son un coste) y los gastos imputados desde Gastos
 * (RF-NUC-174), en la del gasto. Nada se cuenta dos veces: un gasto con origen no se puede imputar. Es el
 * mismo total que `sumCostsBySubject` del núcleo salvo que alguien cambie la fecha del gasto en Gastos,
 * que no mueve la del registro (apartado 8.1).
 */
export async function loadCostEntries(ctx: HouseholdContext, vehicleId: string, { from, to }: CostPeriod, t: Translate): Promise<CostEntry[]> {
  const { db } = ctx;
  const low = from ?? "0001-01-01";
  const high = to ?? "9999-12-31";
  const [refuels, records, inspections, policies, taxes, fines, others, settings, costs] = await Promise.all([
    db.selectFrom("vehicles_refuel").select(["id", "refuelDate as date", "energyKind", "amountCents"]).where("vehicleId", "=", vehicleId).where("amountCents", "is not", null).where("refuelDate", ">=", low).where("refuelDate", "<=", high).execute(),
    db.selectFrom("vehicles_service_record").select(["id", "serviceDate as date", "kind", "title", "amountCents"]).where("vehicleId", "=", vehicleId).where("amountCents", "is not", null).where("serviceDate", ">=", low).where("serviceDate", "<=", high).execute(),
    db.selectFrom("vehicles_inspection").select(["id", "inspectionDate as date", "amountCents"]).where("vehicleId", "=", vehicleId).where("amountCents", "is not", null).where("inspectionDate", ">=", low).where("inspectionDate", "<=", high).execute(),
    db.selectFrom("vehicles_insurance_policy").select(["id", "paidOn as date", "amountCents"]).where("vehicleId", "=", vehicleId).where("amountCents", "is not", null).where("paidOn", ">=", low).where("paidOn", "<=", high).execute(),
    db.selectFrom("vehicles_tax_payment").select(["id", "paidOn as date", "year", "amountCents"]).where("vehicleId", "=", vehicleId).where("paidOn", ">=", low).where("paidOn", "<=", high).execute(),
    db.selectFrom("vehicles_fine").select(["id", "paidOn as date", "amountCents"]).where("vehicleId", "=", vehicleId).where("status", "=", "PAID").where("paidOn", ">=", low).where("paidOn", "<=", high).execute(),
    db.selectFrom("vehicles_other_cost").select(["id", "costDate as date", "description", "amountCents"]).where("vehicleId", "=", vehicleId).where("costDate", ">=", low).where("costDate", "<=", high).execute(),
    readSettings(db),
    listCostsBySubject(ctx, refOf("vehicle", vehicleId), { from: from ?? undefined, to: to ?? undefined }, t),
  ]);
  const entry = (entityType: CostableEntity, category: VehicleCostCategory, title: string, row: { id: string; date: PlainDate | null; amountCents: number | null }): CostEntry => ({
    entityType,
    entityId: row.id,
    category,
    // Las dos son seguras: las consultas dejan fuera lo que no las tiene.
    date: row.date as PlainDate,
    amountCents: row.amountCents as number,
    title,
    path: PATHS[entityType](vehicleId, row.id),
  });
  const profile = settings.countryProfile;
  const household = `/h/${ctx.householdId}`;
  return [
    ...refuels.map((row) => entry("refuel", "FUEL", t(row.energyKind === "ELECTRICITY" ? "vehicles.refuel.charge" : "vehicles.refuel.refuel"), row)),
    ...records.map((row) => entry("serviceRecord", serviceCostCategory(row.kind), row.title, row)),
    ...inspections.map((row) => entry("inspection", "INSPECTION", t(`vehicles.profile.${profile}.inspectionName`), row)),
    ...policies.map((row) => entry("insurancePolicy", "INSURANCE", t("vehicles.entity.insurancePolicy"), row)),
    ...taxes.map((row) => entry("taxPayment", "TAX", t(`vehicles.due.taxOf.${profile}`, { year: String(row.year) }), row)),
    ...fines.map((row) => entry("fine", "FINE", t("vehicles.entity.fine"), row)),
    ...others.map((row) => entry("otherCost", "OTHER", row.description, row)),
    // Quien no puede abrir el gasto se queda en la ficha del vehículo, que también lo lista.
    ...costs.filter(isAllocatedCost).map((cost): CostEntry => ({
      entityType: cost.source.entityType,
      entityId: cost.source.entityId,
      category: "ALLOCATED",
      date: cost.date,
      title: cost.description,
      amountCents: cost.amountCents,
      path: cost.link ? cost.link.href.slice(household.length) : PATHS.vehicle(vehicleId),
    })),
  ].sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.entityId < b.entityId ? 1 : -1));
}

/** Total y categorías con algo, de mayor a menor. */
export function sumByCategory(entries: readonly CostEntry[]) {
  const categories = new Map<string, { totalCents: number; count: number }>();
  let totalCents = 0;
  for (const { category, amountCents } of entries) {
    totalCents += amountCents;
    const current = categories.get(category) ?? { totalCents: 0, count: 0 };
    categories.set(category, { totalCents: current.totalCents + amountCents, count: current.count + 1 });
  }
  return { totalCents, categories: [...categories].map(([category, value]) => ({ category, ...value })).sort((a, b) => b.totalCents - a.totalCents || (a.category < b.category ? -1 : 1)) };
}
