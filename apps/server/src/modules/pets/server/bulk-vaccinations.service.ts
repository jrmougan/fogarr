import type { PlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { skipFrom } from "@/core/reminders";
import { planQuery, refreshCarePlans } from "./care-plan-refresh";
import { doneDay, lockCurrentPet, sourceOf, todayOf, type PetsSource } from "./common";
import type { In, Out } from "./contract-types";
import { assertLinks, planChange } from "./health-support";
import { carePlanKey } from "./reminder-keys";
import { announceVaccination, assertValidity, toVaccinations, vaccinationQuery } from "./vaccinations.service";

/**
 * Deja sin avisar una pauta que, con el historial, ya estaba vencida: en la ficha se ve. Se OMITE su
 * recordatorio en vez de cancelarlo porque el repaso diario repone los cancelados, y el de una fecha ya
 * cerrada no.
 */
async function silencePastDue(source: PetsSource, carePlanId: string, dueDate: PlainDate): Promise<void> {
  const pending = await source.db.selectFrom("core_reminder").select("id").where("dedupeKey", "=", carePlanKey(carePlanId)).where("status", "=", "PENDING").where("dueDate", "=", dueDate).executeTakeFirst();
  if (pending) await skipFrom({ ...source, actor: { kind: "system", memberId: null } }, pending.id);
}

/** Vuelca varias vacunas de una cartilla en papel (RF-MAS-24): o entran todas o ninguna. */
export async function createVaccinations(ctx: HouseholdContext, input: In["vaccinations"]["createMany"], _t: Translate): Promise<Out["vaccinations"]["createMany"]> {
  requirePermission(ctx, "pets.health.create");
  const items = input.items.map((item, index) => {
    const administeredOn = doneDay(ctx, item.administeredOn, `items.${index}.administeredOn`);
    assertValidity(item.validUntilDate ?? null, administeredOn);
    return { ...item, id: createId(), administeredOn, carePlanId: item.carePlanId ?? null };
  });
  return ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const pet = await lockCurrentPet(tx, input.petId);
    // La última de cada pauta es la que la cumple.
    const latest = new Map<string, PlainDate>();
    for (const { carePlanId, administeredOn } of items) if (carePlanId !== null && administeredOn > (latest.get(carePlanId) ?? "")) latest.set(carePlanId, administeredOn);
    for (const carePlanId of latest.keys()) await assertLinks(inside, pet.id, "VACCINATION", { carePlanId, contactId: null }, null);
    const dueBefore = new Map(latest.size === 0 ? [] : (await planQuery(tx).where("id", "in", [...latest.keys()]).execute()).map((plan) => [plan.id, plan.nextDueDate]));

    await tx
      .insertInto("pets_vaccination")
      .values(
        items.map((item) => ({
          id: item.id,
          petId: pet.id,
          administeredOn: item.administeredOn,
          name: item.name,
          targets: [],
          productName: item.productName ?? null,
          batchNumber: item.batchNumber ?? null,
          validUntilDate: item.validUntilDate ?? null,
          carePlanId: item.carePlanId,
          createdByMemberId: ctx.member.id,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })),
      )
      .execute();
    const source = sourceOf(ctx, tx);
    const next = new Map<string, PlainDate | null>();
    for (const [carePlanId, doneOn] of latest) {
      const due = (await refreshCarePlans(source, pet, planChange(null, carePlanId, doneOn))).get(carePlanId) ?? null;
      next.set(carePlanId, due);
      if (due !== null && due < todayOf(ctx) && due !== dueBefore.get(carePlanId)) await silencePastDue(source, carePlanId, due);
    }
    for (const item of items) await announceVaccination(ctx, tx, "recorded", pet, item.id, item.carePlanId, next.get(item.carePlanId ?? ""));

    const rows = new Map((await vaccinationQuery(tx).where("id", "in", items.map((item) => item.id)).execute()).map((row) => [row.id, row]));
    return { items: await toVaccinations(inside, items.flatMap((item) => rows.get(item.id) ?? [])) };
  });
}
