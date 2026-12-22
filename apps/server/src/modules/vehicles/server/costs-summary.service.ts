import { serviceCostCategory } from "@fogarr/module-vehicles/domain/costs";
import { MAX_COST_ENTRIES, type CostEntry, type VehicleCostCategory } from "@fogarr/module-vehicles/domain/types";
import { isAllocatedCost } from "@fogarr/core/kernel";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { listCostsBySubject } from "@/core/costs";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { readSettings } from "./read-settings";
import { readVehicle, refOf, todayOf } from "./common";
import type { In, Out } from "./contract-types";
import { invalid } from "./errors";
import { PATHS } from "./resolvers";

/**
 * Costes de un vehículo por categoría y por mes (RF-VEH-41). Suma los registros del módulo, cada uno
 * en SU fecha, y los gastos imputados al vehículo desde Gastos (RF-NUC-174), en la del gasto. Nada se
 * cuenta dos veces: un gasto con origen no se puede imputar. Es el mismo total que `sumCostsBySubject` del núcleo salvo que alguien cambie la fecha del
 * gasto en Gastos, que no mueve la del registro (apartado 8.1).
 */
export async function getCosts(ctx: HouseholdContext, input: In["costs"]["get"], t: Translate): Promise<Out["costs"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const { id: vehicleId } = await readVehicle(ctx, input.vehicleId);
  const today = todayOf(ctx);
  const from = input.all ? null : (input.from ?? (input.to === undefined ? addToPlainDate(today, { years: -1, days: 1 }) : null));
  // Sin fechas, hasta hoy: el seguro ya renovado cuenta cuando empiece.
  const to = input.all ? null : (input.to ?? (input.from === undefined ? today : null));
  if (from !== null && to !== null && from > to) throw invalid("to", "El periodo termina antes de empezar");

  const { db } = ctx;
  const low = from ?? "0001-01-01";
  const high = to ?? "9999-12-31";
  const [refuels, records, inspections, policies, settings, costs] = await Promise.all([
    db.selectFrom("vehicles_refuel").select(["id", "refuelDate as date", "energyKind", "amountCents"]).where("vehicleId", "=", vehicleId).where("amountCents", "is not", null).where("refuelDate", ">=", low).where("refuelDate", "<=", high).execute(),
    db.selectFrom("vehicles_service_record").select(["id", "serviceDate as date", "kind", "title", "amountCents"]).where("vehicleId", "=", vehicleId).where("amountCents", "is not", null).where("serviceDate", ">=", low).where("serviceDate", "<=", high).execute(),
    db.selectFrom("vehicles_inspection").select(["id", "inspectionDate as date", "amountCents"]).where("vehicleId", "=", vehicleId).where("amountCents", "is not", null).where("inspectionDate", ">=", low).where("inspectionDate", "<=", high).execute(),
    db.selectFrom("vehicles_insurance_policy").select(["id", "startDate as date", "amountCents"]).where("vehicleId", "=", vehicleId).where("amountCents", "is not", null).where("startDate", ">=", low).where("startDate", "<=", high).execute(),
    readSettings(db),
    listCostsBySubject(ctx, refOf("vehicle", vehicleId), { from: from ?? undefined, to: to ?? undefined }, t),
  ]);
  const entry = (entityType: "refuel" | "serviceRecord" | "inspection" | "insurancePolicy", category: VehicleCostCategory, title: string, row: { id: string; date: string; amountCents: number | null }): CostEntry => ({
    entityType,
    entityId: row.id,
    category,
    date: row.date,
    title,
    amountCents: row.amountCents ?? 0,
    path: PATHS[entityType](vehicleId, row.id),
  });
  const inspectionName = t(`vehicles.profile.${settings.countryProfile}.inspectionName`);
  const household = `/h/${ctx.householdId}`;
  // Quien no puede abrir el gasto se queda en la ficha del vehículo, que también lo lista.
  const allocated = costs.filter(isAllocatedCost).map((cost): CostEntry => ({
    entityType: cost.source.entityType,
    entityId: cost.source.entityId,
    category: "ALLOCATED",
    date: cost.date,
    title: cost.description,
    amountCents: cost.amountCents,
    path: cost.link ? cost.link.href.slice(household.length) : PATHS.vehicle(vehicleId),
  }));
  const entries = [
    ...refuels.map((row) => entry("refuel", "FUEL", t(row.energyKind === "ELECTRICITY" ? "vehicles.refuel.charge" : "vehicles.refuel.refuel"), row)),
    ...records.map((row) => entry("serviceRecord", serviceCostCategory(row.kind), row.title, row)),
    ...inspections.map((row) => entry("inspection", "INSPECTION", inspectionName, row)),
    ...policies.map((row) => entry("insurancePolicy", "INSURANCE", t("vehicles.entity.insurancePolicy"), row)),
    ...allocated,
  ].sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.entityId < b.entityId ? 1 : -1));

  const categories = new Map<string, { totalCents: number; count: number }>();
  const months = new Map<string, number>();
  let totalCents = 0;
  for (const { category, date, amountCents } of entries) {
    totalCents += amountCents;
    const current = categories.get(category) ?? { totalCents: 0, count: 0 };
    categories.set(category, { totalCents: current.totalCents + amountCents, count: current.count + 1 });
    months.set(date.slice(0, 7), (months.get(date.slice(0, 7)) ?? 0) + amountCents);
  }
  return {
    from,
    to,
    currency: ctx.household.currency,
    totalCents,
    categories: [...categories].map(([category, value]) => ({ category, ...value })).sort((a, b) => b.totalCents - a.totalCents || (a.category < b.category ? -1 : 1)),
    months: [...months].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, cents]) => ({ month, totalCents: cents })),
    entries: entries.slice(0, MAX_COST_ENTRIES),
    truncated: entries.length > MAX_COST_ENTRIES,
  };
}
