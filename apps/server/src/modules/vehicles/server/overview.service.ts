import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { vehicleQuery } from "./common";
import type { In, Out } from "./contract-types";
import { byUrgency, loadDues } from "./dues";
import { openIssueRows } from "./issues.service";
import { PATHS } from "./resolvers";

const MAX_UPCOMING = 20;
const MAX_OPEN_ISSUES = 20;

/** Garaje y widget (RF-VEH-37): lo vencido y lo próximo de todos los vehículos, por urgencia, y sus averías sin resolver. */
export async function getOverview(ctx: HouseholdContext, _input: In["overview"]["get"], t: Translate): Promise<Out["overview"]["get"]> {
  requirePermission(ctx, "vehicles.vehicle.read");
  const vehicles = await vehicleQuery(ctx.db).where("archivedAt", "is", null).orderBy("name").orderBy("id").execute();
  const [dues, issues] = await Promise.all([loadDues(ctx, vehicles, t), openIssueRows(ctx.db, vehicles.map((vehicle) => vehicle.id), MAX_OPEN_ISSUES)]);
  const names = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle.name]));
  const openIssues = issues.map(({ id, vehicleId, title, severity, status }) => ({ id, vehicleId, vehicleName: names.get(vehicleId) ?? "", title, severity, status, path: PATHS.issue(vehicleId, id) }));
  const upcoming = [...dues.values()].flatMap((due) => due.items.filter((item) => item.status !== "OK")).sort(byUrgency).slice(0, MAX_UPCOMING);
  return { upcoming, openIssues, vehicleCount: vehicles.length, suggestedVehicleId: await suggestedVehicle(ctx, vehicles) };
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
