import { createId } from "@fogarr/core/lib/ids";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { planQuery } from "./care-plan-refresh";
import { announcePlan, toCarePlans } from "./care-plans.service";
import { lockCurrentPet } from "./common";
import type { In, Out } from "./contract-types";
import { invalid, notFound } from "./errors";

/**
 * Copia pautas de otra mascota del hogar (RF-MAS-35): qué toca, cada cuánto y con qué antelación. Sin fechas,
 * así que no avisan hasta que alguien ponga la última vez; sin notas, que hablan de la otra.
 */
export async function copyCarePlans(ctx: HouseholdContext, input: In["carePlans"]["copy"], _t: Translate): Promise<Out["carePlans"]["copy"]> {
  requirePermission(ctx, "pets.health.create");
  return ctx.db.transaction(async (tx) => {
    const pet = await lockCurrentPet(tx, input.petId);
    const wanted = [...new Set(input.carePlanIds)];
    const found = new Map((await planQuery(tx).where("id", "in", wanted).execute()).map((plan) => [plan.id, plan]));
    const plans = wanted.map((id) => {
      const plan = found.get(id);
      if (!plan) throw notFound("Pauta");
      if (plan.petId === pet.id) throw invalid("carePlanIds", "La pauta ya es de esta mascota");
      return plan;
    });
    const rows = await tx
      .insertInto("pets_care_plan")
      .values(
        plans.map((plan) => ({
          id: createId(),
          petId: pet.id,
          kind: plan.kind,
          name: plan.name,
          intervalValue: plan.intervalValue,
          intervalUnit: plan.intervalUnit,
          isRequired: plan.isRequired,
          leadTimeDays: plan.leadTimeDays,
          createdByMemberId: ctx.member.id,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })),
      )
      .returningAll()
      .execute();
    for (const row of rows) await announcePlan(ctx, tx, "created", pet, row.id);
    return { items: await toCarePlans({ ...ctx, db: tx }, rows) };
  });
}
