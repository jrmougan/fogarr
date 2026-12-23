import { PET_COST_ORIGINS } from "@fogarr/module-pets/domain/enums";
import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { sumCostsBySubject } from "@/core/costs";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { readPet, refOf, todayOf } from "./common";
import type { In, Out } from "./contract-types";
import { costGroups, rangeOf, totalOf } from "./cost-breakdown";

/**
 * Lo gastado en una mascota (RF-MAS-113). Sale de los costes del núcleo, no de los registros: si alguien
 * corrige el gasto en Gastos, cuenta lo corregido.
 */
export async function getPetCosts(ctx: HouseholdContext, input: In["pets"]["costs"], _t: Translate): Promise<Out["pets"]["costs"]> {
  requirePermission(ctx, "pets.cost.read");
  const range = rangeOf(input);
  const pet = refOf("pet", (await readPet(ctx, input.petId)).id);
  const today = todayOf(ctx);
  const [groups, year, months] = await Promise.all([
    costGroups(ctx, range, pet.entityId),
    sumCostsBySubject(ctx, pet, { from: `${today.slice(0, 4)}-01-01` as PlainDate, to: today }),
    sumCostsBySubject(ctx, pet, { from: addToPlainDate(today, { years: -1, days: 1 }), to: today }),
  ]);
  return {
    currency: ctx.household.currency,
    ...range,
    totalCents: totalOf(groups),
    yearToDateCents: year.totalCents,
    last12MonthsCents: months.totalCents,
    byOrigin: PET_COST_ORIGINS.map((origin) => ({ origin, amountCents: totalOf(groups.filter((group) => group.origin === origin)) })).filter((row) => row.amountCents !== 0),
  };
}
