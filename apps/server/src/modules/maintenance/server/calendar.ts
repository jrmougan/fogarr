import { CALENDAR_MAX_PROVIDER_ITEMS } from "@fogarr/core/kernel";
import type { CalendarProvider, HouseholdContext } from "@/core/kernel";
import { canReadCosts, todayOf } from "./common";
import { contractRef } from "./contract-records";
import { interventionRef } from "./intervention-records";

type Range = Parameters<CalendarProvider["list"]>[1];
type Items = Awaited<ReturnType<CalendarProvider["list"]>>;

/** El inicio de cada contrato, también de los dados de baja: pasó. */
async function contractStarts(ctx: HouseholdContext, range: Range): Promise<Items> {
  if (!ctx.can("maintenance.contract.read")) return [];
  const rows = await ctx.db
    .selectFrom("maintenance_contract")
    .select(["id", "name", "startDate"])
    .where("startDate", ">=", range.from)
    .where("startDate", "<=", range.to)
    .orderBy("startDate")
    .orderBy("id")
    .limit(CALENDAR_MAX_PROVIDER_ITEMS + 1)
    .execute();
  const today = todayOf(ctx);
  return rows.flatMap((row) =>
    row.startDate === null
      ? []
      : [
          {
            id: `maintenance:contract:${row.id}:start`,
            date: row.startDate,
            kind: "maintenance.contract.start",
            titleKey: "maintenance.calendar.contractStart",
            titleParams: { contract: row.name },
            ref: contractRef(row.id),
            done: row.startDate < today,
          },
        ],
  );
}

/**
 * Lo que Mantenimiento aporta a la agenda (apartado 8.6): los trabajos ya hechos y el inicio de los
 * contratos. Las tareas, las garantías, las citas y las renovaciones salen solas, son recordatorios.
 * El importe va aparte y solo a quien puede verlo.
 */
export const maintenanceCalendar: CalendarProvider = {
  async list(ctx, range) {
    const starts = await contractStarts(ctx, range);
    if (!ctx.can("maintenance.intervention.read")) return starts;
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
    const works: Items = rows.map((row) => ({
      id: `maintenance:intervention:${row.id}`,
      date: row.performedOn,
      kind: "maintenance.intervention",
      title: row.title,
      ref: interventionRef(row.id),
      done: true,
      ...(row.performedByMemberId === null ? {} : { memberIds: [row.performedByMemberId] }),
      ...(costs && row.costCents !== null ? { amount: { cents: row.costCents, currency: ctx.household.currency } } : {}),
    }));
    // Entre los dos, lo más próximo primero: si no caben todos, el núcleo corta por el final.
    return [...starts, ...works].sort((a, b) => ((a.date ?? "") < (b.date ?? "") ? -1 : (a.date ?? "") > (b.date ?? "") ? 1 : 0));
  },
};
