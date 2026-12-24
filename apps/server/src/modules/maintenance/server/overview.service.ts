import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import { OVERVIEW_BLOCK_SIZE } from "@fogarr/module-maintenance/domain/types";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { pendingChores } from "./chores.service";
import { todayOf } from "./common";
import { expiringContractsBlock } from "./contract-records";
import { notFound } from "./errors";
import { openIssuesBlock } from "./issue-records";
import { readSettings } from "./settings.service";
import { dueTasks } from "./task-links";
import { expiringWarranties } from "./warranty-reminders";

type In = InferContractRouterInputs<typeof maintenanceContract>;
type Out = InferContractRouterOutputs<typeof maintenanceContract>;

/** «Próximas»: las que tocan entre hoy y dentro de 30 días. */
const UPCOMING_DAYS = 30;

/** Recuentos de lo que está en uso: viviendas sin archivar, sus elementos sin retirar y sus tareas activas. */
async function countsOf(ctx: HouseholdContext, propertyId: string | undefined): Promise<Out["overview"]["get"]["counts"]> {
  const { db } = ctx;
  const properties = await db.selectFrom("maintenance_property").select("id").where("archivedAt", "is", null).execute();
  const ids = properties.map((row) => row.id).filter((id) => propertyId === undefined || id === propertyId);
  if (ids.length === 0) return { properties: properties.length, assets: 0, tasks: 0 };
  const assets = await db.selectFrom("maintenance_asset").select((eb) => eb.fn.countAll<number>().as("count")).where("propertyId", "in", ids).where("status", "<>", "RETIRED").executeTakeFirstOrThrow();
  const tasks = await db.selectFrom("maintenance_task").select((eb) => eb.fn.countAll<number>().as("count")).where("propertyId", "in", ids).where("status", "=", "ACTIVE").executeTakeFirstOrThrow();
  return { properties: properties.length, assets: assets.count, tasks: tasks.count };
}

/**
 * Pantalla de inicio (RF-MAN-49): bloques de 5 como mucho, con su total. Con una vivienda elegida,
 * todo es de ella salvo las tareas del hogar, que no son de ninguna.
 */
export async function getOverview(ctx: HouseholdContext, input: In["overview"]["get"], t: Translate): Promise<Out["overview"]["get"]> {
  requirePermission(ctx, "maintenance.task.read");
  const { propertyId } = input;
  if (propertyId !== undefined && !(await ctx.db.selectFrom("maintenance_property").select("id").where("id", "=", propertyId).executeTakeFirst())) throw notFound("Vivienda");
  const today = todayOf(ctx);
  const { warrantySoonDays } = await readSettings(ctx);
  const scope = { ...(propertyId === undefined ? {} : { propertyId }), limit: OVERVIEW_BLOCK_SIZE };
  const chores = await pendingChores(ctx, t, { until: today });
  return {
    // Lo urgente delante: con muchas vencidas, el recorte del bloque lo dejaría fuera (RF-MAN-27).
    overdueTasks: await dueTasks(ctx, { ...scope, to: addToPlainDate(today, { days: -1 }), urgentFirst: true }),
    upcomingTasks: await dueTasks(ctx, { ...scope, from: today, to: addToPlainDate(today, { days: UPCOMING_DAYS }) }),
    chores: { items: chores.slice(0, OVERVIEW_BLOCK_SIZE), total: chores.length },
    expiringWarranties: await expiringWarranties(ctx, { ...scope, until: addToPlainDate(today, { days: warrantySoonDays }) }),
    openIssues: await openIssuesBlock(ctx, scope),
    expiringContracts: await expiringContractsBlock(ctx, scope),
    counts: await countsOf(ctx, propertyId),
  };
}
