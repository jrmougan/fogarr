import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { todayOf } from "./common";
import type { In, Out } from "./contract-types";
import { careOfDay, dosesOfDay, petsById, sortItems, unconfirmedDoses } from "./day";
import { notFound } from "./errors";

/** «Hoy» (RF-MAS-102): rutinas y tomas de un día, y todas las tomas sin confirmar. Lo de salud, solo a quien puede leerlo. */
export async function getToday(ctx: HouseholdContext, input: In["today"]["get"], t: Translate): Promise<Out["today"]["get"]> {
  requirePermission(ctx, "pets.care.read");
  const { petId } = input;
  const date = input.date ?? todayOf(ctx);
  const pets = await petsById(ctx.db);
  if (petId !== undefined && !pets.has(petId)) throw notFound("Mascota");
  const health = ctx.can("pets.health.read");
  const [care, doses, unconfirmed] = await Promise.all([
    careOfDay(ctx, { date, petId }, pets, t),
    health ? dosesOfDay(ctx, { date, petId }, pets) : [],
    health ? unconfirmedDoses(ctx.db, { petId }) : [],
  ]);
  return { date, items: sortItems([...doses, ...care], date, ctx.household.timezone), unconfirmedDoses: unconfirmed };
}
