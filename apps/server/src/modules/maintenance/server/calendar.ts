import { CALENDAR_MAX_PROVIDER_ITEMS } from "@fogarr/core/kernel";
import type { CalendarProvider } from "@/core/kernel";
import { canReadCosts } from "./common";
import { interventionRef } from "./intervention-records";

/**
 * Lo que Mantenimiento aporta a la agenda (apartado 8.6): los trabajos ya hechos. Las tareas y las
 * garantías salen solas, son recordatorios. El importe va aparte y solo a quien puede verlo.
 */
export const maintenanceCalendar: CalendarProvider = {
  async list(ctx, range) {
    if (!ctx.can("maintenance.intervention.read")) return [];
    const rows = await ctx.db
      .selectFrom("maintenance_intervention")
      .select(["id", "title", "performedOn", "performedByMemberId", "costCents"])
      .where("performedOn", ">=", range.from)
      .where("performedOn", "<=", range.to)
      .orderBy("performedOn")
      .orderBy("id")
      // Uno más del máximo: el núcleo lo recorta y dice que falta algo.
      .limit(CALENDAR_MAX_PROVIDER_ITEMS + 1)
      .execute();
    const costs = canReadCosts(ctx);
    return rows.map((row) => ({
      id: `maintenance:intervention:${row.id}`,
      date: row.performedOn,
      kind: "maintenance.intervention",
      title: row.title,
      ref: interventionRef(row.id),
      done: true,
      ...(row.performedByMemberId === null ? {} : { memberIds: [row.performedByMemberId] }),
      ...(costs && row.costCents !== null ? { amount: { cents: row.costCents, currency: ctx.household.currency } } : {}),
    }));
  },
};
