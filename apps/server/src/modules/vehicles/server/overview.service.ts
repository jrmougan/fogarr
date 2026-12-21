import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { vehicleQuery } from "./common";
import type { In, Out } from "./contract-types";
import { byUrgency, loadDues } from "./dues";

const MAX_UPCOMING = 20;

/** Garaje y widget (RF-VEH-37): lo vencido y lo próximo de todos los vehículos, por urgencia. */
export async function getOverview(ctx: HouseholdContext, _input: In["overview"]["get"], t: Translate): Promise<Out["overview"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicles = await vehicleQuery(ctx.db).where("archivedAt", "is", null).orderBy("name").orderBy("id").execute();
  const dues = await loadDues(ctx, vehicles, t);
  const upcoming = [...dues.values()].flatMap((due) => due.items.filter((item) => item.status !== "OK")).sort(byUrgency).slice(0, MAX_UPCOMING);
  return { upcoming, vehicleCount: vehicles.length, suggestedVehicleId: await suggestedVehicle(ctx, vehicles) };
}

/** El del último repostaje de quien mira; si no, el que conduce; si no, el único o el primero (RF-VEH-08 d). */
async function suggestedVehicle(ctx: HouseholdContext, vehicles: ReadonlyArray<{ id: string; tracksEnergy: boolean }>): Promise<string | null> {
  const candidates = vehicles.filter((vehicle) => vehicle.tracksEnergy).map((vehicle) => vehicle.id);
  if (candidates.length < 2) return candidates[0] ?? null;
  const last = await ctx.db.selectFrom("vehicles_refuel").select("vehicleId").where("createdByMemberId", "=", ctx.member.id).where("vehicleId", "in", candidates).orderBy("createdAt", "desc").orderBy("id", "desc").limit(1).executeTakeFirst();
  if (last) return last.vehicleId;
  const driven = await ctx.db.selectFrom("vehicles_driver").select("vehicleId").where("memberId", "=", ctx.member.id).where("vehicleId", "in", candidates).orderBy("isPrimary", "desc").orderBy("createdAt").limit(1).executeTakeFirst();
  return driven?.vehicleId ?? candidates[0] ?? null;
}
