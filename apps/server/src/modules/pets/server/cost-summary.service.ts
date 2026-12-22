import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import type { In, Out } from "./contract-types";
import { costGroups, rangeOf, totalOf } from "./cost-breakdown";

/** Lo gastado por mascota y lo compartido (RF-MAS-114), sin repartir lo segundo entre ellas. */
export async function getCostSummary(ctx: HouseholdContext, input: In["costs"]["summary"], _t: Translate): Promise<Out["costs"]["summary"]> {
  requirePermission(ctx, "pets.cost.read");
  const range = rangeOf(input);
  const [groups, pets, supplies, policies] = await Promise.all([
    costGroups(ctx, range),
    ctx.db.selectFrom("pets_pet").select(["id", "name"]).execute(),
    ctx.db.selectFrom("pets_supply").select("id").execute(),
    ctx.db.selectFrom("pets_insurance_policy").select("id").execute(),
  ]);
  const shared = new Set([...supplies.map((row) => `supply:${row.id}`), ...policies.map((row) => `insurancePolicy:${row.id}`)]);
  const byPet = pets
    .map((pet) => ({ petId: pet.id, petName: pet.name, amountCents: totalOf(groups.filter((group) => group.subjectType === "pet" && group.subjectId === pet.id)) }))
    .filter((row) => row.amountCents !== 0)
    .sort((a, b) => b.amountCents - a.amountCents || a.petName.localeCompare(b.petName) || (a.petId < b.petId ? -1 : 1));
  const totalCents = totalOf(groups);
  const sharedCents = totalOf(groups.filter((group) => shared.has(`${group.subjectType}:${group.subjectId}`)));
  return {
    currency: ctx.household.currency,
    ...range,
    totalCents,
    pets: byPet,
    sharedCents,
    otherCents: totalCents - sharedCents - byPet.reduce((sum, row) => sum + row.amountCents, 0),
  };
}
