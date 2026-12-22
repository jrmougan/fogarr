import { odometerAt, odometerScale, type OdometerPoint } from "@fogarr/module-vehicles/domain/odometer-rules";
import { computeTco } from "@fogarr/module-vehicles/domain/tco";
import { addToPlainDate, todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { readVehicle, todayOf, type VehicleRow } from "./common";
import type { In, Out } from "./contract-types";
import { loadCostEntries, sumByCategory } from "./cost-entries";
import { odometerPoints } from "./odometer-store";

/**
 * Kilómetros hechos desde la compra hasta `until`, contando los cambios de cuentakilómetros; `null` si no
 * se sabe con cuántos se compró o no hay lecturas. Sin fecha de compra, los de compra son los de la
 * primera época.
 */
function distanceSincePurchase(vehicle: VehicleRow, points: readonly OdometerPoint[], until: PlainDate): number | null {
  const { purchaseOdometerKm, purchaseDate } = vehicle;
  const last = vehicle.tracksOdometer ? odometerAt(points, until) : null;
  if (last === null || purchaseOdometerKm === null) return null;
  const scale = odometerScale(points);
  const distance = scale.toTotal(last.km, last.date) - scale.toTotal(purchaseOdometerKm, purchaseDate ?? "0001-01-01");
  return distance < 0 ? null : distance;
}

/** El seguro se paga a menudo unos días antes de recoger el vehículo. */
const PREPAID_DAYS = 30;

/** Desde cuándo se suman los costes: la compra o, si fue antes, el pago del seguro que ya lo cubría ese día. */
async function costsSince(db: TenantDb, vehicle: VehicleRow): Promise<PlainDate | null> {
  const { id, purchaseDate } = vehicle;
  if (purchaseDate === null) return null;
  const prepaid = await db
    .selectFrom("vehicles_insurance_policy")
    .select("paidOn")
    .where("vehicleId", "=", id)
    .where("endDate", ">=", purchaseDate)
    .where("paidOn", ">=", addToPlainDate(purchaseDate, { days: -PREPAID_DAYS }))
    .where("paidOn", "<", purchaseDate)
    .orderBy("paidOn")
    .limit(1)
    .executeTakeFirst();
  return prepaid?.paidOn ?? purchaseDate;
}

/** Coste total de propiedad (RF-VEH-40): lo mismo que suma `costs.get` desde la compra hasta hoy o la baja, más lo que ha perdido de valor. */
export async function getTco(ctx: HouseholdContext, input: In["tco"]["get"], t: Translate): Promise<Out["tco"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicle = await readVehicle(ctx, input.vehicleId);
  const from = await costsSince(ctx.db, vehicle);
  const to = vehicle.archivedAt === null ? todayOf(ctx) : (vehicle.disposalDate ?? todayIn(ctx.household.timezone, vehicle.archivedAt));
  const [all, points] = await Promise.all([loadCostEntries(ctx, vehicle.id, { from, to }, t), odometerPoints(ctx.db, vehicle.id)]);
  const { totalCents: usageCents, categories } = sumByCategory(input.includeFines === false ? all.filter((entry) => entry.category !== "FINE") : all);
  const distanceKm = distanceSincePurchase(vehicle, points, to);
  const { purchasePriceCents, estimatedValueCents } = vehicle;
  // Dado de baja como chatarra y sin precio: ya no vale nada, diga lo que diga la última estimación.
  const salePriceCents = vehicle.archivedAt === null ? null : (vehicle.salePriceCents ?? (vehicle.archiveReason === "SCRAPPED" ? 0 : null));
  const tco = computeTco({ purchasePriceCents, salePriceCents, estimatedValueCents, usageCents, purchaseDate: vehicle.purchaseDate, until: to, distanceKm });
  return {
    from,
    to,
    currency: ctx.household.currency,
    purchasePriceCents,
    currentValueCents: tco.depreciationBasis === "SALE" ? salePriceCents : tco.depreciationBasis === "ESTIMATE" ? estimatedValueCents : null,
    usageCents,
    categories,
    distanceKm,
    ...tco,
  };
}
