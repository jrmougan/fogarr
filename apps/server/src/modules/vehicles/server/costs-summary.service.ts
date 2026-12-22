import { MAX_COST_ENTRIES } from "@fogarr/module-vehicles/domain/types";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { readVehicle, todayOf } from "./common";
import type { In, Out } from "./contract-types";
import { loadCostEntries, sumByCategory } from "./cost-entries";
import { invalid } from "./errors";

/** Costes de un vehículo por categoría y por mes (RF-VEH-41), con los registros que los suman. */
export async function getCosts(ctx: HouseholdContext, input: In["costs"]["get"], t: Translate): Promise<Out["costs"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const { id: vehicleId } = await readVehicle(ctx, input.vehicleId);
  const today = todayOf(ctx);
  const from = input.all ? null : (input.from ?? (input.to === undefined ? addToPlainDate(today, { years: -1, days: 1 }) : null));
  const to = input.all ? null : (input.to ?? (input.from === undefined ? today : null));
  if (from !== null && to !== null && from > to) throw invalid("to", "El periodo termina antes de empezar");

  const entries = await loadCostEntries(ctx, vehicleId, { from, to }, t);
  const months = new Map<string, number>();
  for (const { date, amountCents } of entries) months.set(date.slice(0, 7), (months.get(date.slice(0, 7)) ?? 0) + amountCents);
  return {
    from,
    to,
    currency: ctx.household.currency,
    ...sumByCategory(entries),
    months: [...months].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, cents]) => ({ month, totalCents: cents })),
    entries: entries.slice(0, MAX_COST_ENTRIES),
    truncated: entries.length > MAX_COST_ENTRIES,
  };
}
