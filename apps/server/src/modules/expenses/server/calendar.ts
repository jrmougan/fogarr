import { CALENDAR_MAX_PROVIDER_ITEMS } from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { upcomingDates } from "@fogarr/module-expenses/domain/recurring";
import type { CalendarProvider } from "@/core/kernel";
import { seriesRef } from "./recurring.service";

/**
 * Lo que Gastos aporta a la agenda (RF-GAS-52 CA2): los gastos que crearán las series activas, de hoy
 * en adelante. Los de una serie que aún crea killbill se anuncian diciéndolo y sin importe, que puede no ser el de allí. Fuera de un hogar `ACTIVE` no se crea ninguno, así que no se anuncian.
 */
export const expensesCalendar: CalendarProvider = {
  async list(ctx, range) {
    if (!ctx.can("expenses.recurring.read") || ctx.household.status !== "ACTIVE") return [];
    const today = todayIn(ctx.household.timezone, ctx.now);
    const from = range.from > today ? range.from : today;
    if (range.to < from) return [];
    const series = await ctx.db
      .selectFrom("expenses_recurring_series")
      .select(["id", "description", "amountCents", "unit", "every", "startDate", "anchorDay", "endDate", "nextRunDate", "status", "awaitsImport"])
      .where("status", "=", "ACTIVE")
      .where("nextRunDate", "<=", range.to)
      .where((eb) => eb.or([eb("endDate", "is", null), eb("endDate", ">=", from)]))
      .orderBy("id")
      .execute();
    // Uno más del máximo: el núcleo lo recorta y dice que falta algo.
    const limit = CALENDAR_MAX_PROVIDER_ITEMS + 1;
    return series
      .flatMap((row) => upcomingDates(row, from, range.to, limit).map((date) => ({ row, date })))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.row.id < b.row.id ? -1 : 1))
      .slice(0, limit)
      .map(({ row, date }) => ({
        id: `expenses:recurringSeries:${row.id}:${date}`,
        date,
        kind: "expenses.recurringSeries",
        ref: seriesRef(row.id),
        ...(row.awaitsImport
          ? { titleKey: "expenses.calendar.fromKillbill", titleParams: { description: row.description } }
          : { title: row.description, amount: { cents: row.amountCents, currency: ctx.household.currency } }),
      }));
  },
};
