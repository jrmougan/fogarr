import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { sumAllocatedCosts, sumCostsBySubject } from "@/core/costs";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { readPet, refOf, todayOf } from "./common";
import type { In, Out } from "./contract-types";
import { invalid } from "./errors";

/**
 * Lo gastado en una mascota (RF-MAS-113). Sale de los costes del núcleo, no de las visitas: si alguien
 * corrige el gasto en Gastos, cuenta lo corregido. Hoy el módulo solo registra costes de visitas; lo demás
 * son gastos imputados.
 */
export async function getPetCosts(ctx: HouseholdContext, input: In["pets"]["costs"], _t: Translate): Promise<Out["pets"]["costs"]> {
  requirePermission(ctx, "pets.cost.read");
  const from = input.from ?? null;
  const to = input.to ?? null;
  if (from !== null && to !== null && from > to) throw invalid("to", "El rango termina antes de empezar");
  const pet = refOf("pet", (await readPet(ctx, input.petId)).id);
  const today = todayOf(ctx);
  const range = { ...(from === null ? {} : { from }), ...(to === null ? {} : { to }) };
  const [total, allocations, year, months] = await Promise.all([
    sumCostsBySubject(ctx, pet, range),
    sumAllocatedCosts(ctx, pet, { ...range, entityId: pet.entityId }),
    sumCostsBySubject(ctx, pet, { from: `${today.slice(0, 4)}-01-01` as PlainDate, to: today }),
    sumCostsBySubject(ctx, pet, { from: addToPlainDate(today, { years: -1, days: 1 }), to: today }),
  ]);
  const allocatedCents = allocations.reduce((sum, row) => sum + row.totalCents, 0);
  return {
    currency: ctx.household.currency,
    from,
    to,
    totalCents: total.totalCents,
    yearToDateCents: year.totalCents,
    last12MonthsCents: months.totalCents,
    byOrigin: [
      { origin: "VET" as const, amountCents: total.totalCents - allocatedCents },
      { origin: "ALLOCATED" as const, amountCents: allocatedCents },
    ].filter((row) => row.amountCents !== 0),
  };
}
