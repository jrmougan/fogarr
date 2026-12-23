import { dueStatus } from "@fogarr/module-pets/domain/care-plan-schedule";
import { carePlanTemplates } from "@fogarr/module-pets/domain/care-plan-templates";
import type { PetCarePlanKind } from "@fogarr/module-pets/domain/enums";
import type { CarePlan } from "@fogarr/module-pets/domain/types";
import type { PageQuery } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { keysetPage, toPage, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { planQuery, refreshCarePlans, type PlanRow } from "./care-plan-refresh";
import { canDeleteRecord, changedFields, doneDay, isCurrent, lockCurrentPet, lockPet, refOf, requireDeleteRecord, sourceOf, todayOf, type PetRow } from "./common";
import type { In, Out } from "./contract-types";
import { invalid, notFound } from "./errors";
import { fitsPlan, sent } from "./health-support";
import { readSettings } from "./read-settings";

// Pautas preventivas (RF-MAS-30 a RF-MAS-34). La última vez, la próxima fecha y el aviso los pone
// `refreshCarePlans`; aquí solo se guarda lo que decide el hogar.

const BY_NAME = [
  { column: "name", direction: "asc" },
  { column: "id", direction: "asc" },
] as const;

export async function toCarePlans(ctx: HouseholdContext, rows: readonly PlanRow[]): Promise<CarePlan[]> {
  if (rows.length === 0) return [];
  const pets = await ctx.db.selectFrom("pets_pet").select(["id", "status"]).where("id", "in", [...new Set(rows.map((row) => row.petId))]).execute();
  const current = new Set(pets.filter(isCurrent).map((pet) => pet.id));
  const today = todayOf(ctx);
  return rows.map((row) => ({
    id: row.id,
    petId: row.petId,
    kind: row.kind,
    name: row.name,
    templateKey: row.templateKey,
    intervalValue: row.intervalValue,
    intervalUnit: row.intervalUnit,
    isRequired: row.isRequired,
    lastDoneOn: row.lastDoneOn,
    baselineDoneOn: row.baselineDoneOn,
    nextDueDate: row.nextDueDate,
    isDueDateManual: row.manualDueDate !== null,
    status: row.isActive && row.nextDueDate !== null ? dueStatus(row.nextDueDate, today) : null,
    leadTimeDays: row.leadTimeDays,
    isActive: row.isActive,
    notes: row.notes,
    createdByMemberId: row.createdByMemberId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    canUpdate: current.has(row.petId) && ctx.can("pets.health.update"),
    canDelete: canDeleteRecord(ctx, row.createdByMemberId),
  }));
}

async function planOf(db: TenantDb, id: string): Promise<PlanRow> {
  const row = await planQuery(db).where("id", "=", id).executeTakeFirst();
  if (!row) throw notFound("Pauta");
  return row;
}
const view = async (ctx: HouseholdContext, id: string): Promise<CarePlan> => (await toCarePlans(ctx, [await planOf(ctx.db, id)]))[0] as CarePlan;

/** Sin un conjunto revisado no hay ninguna (RF-MAS-32 e). */
export async function listCarePlanTemplates(ctx: HouseholdContext, input: In["carePlanTemplates"]["list"], t: Translate): Promise<Out["carePlanTemplates"]["list"]> {
  requirePermission(ctx, "pets.health.read");
  const { templateSet } = await readSettings(ctx.db);
  return { items: carePlanTemplates(templateSet, input.speciesKey).map(({ species: _species, ...template }) => ({ ...template, name: t(`pets.template.${template.key}`) })) };
}

export async function listCarePlans(ctx: HouseholdContext, input: In["carePlans"]["list"] & PageQuery, _t: Translate): Promise<Out["carePlans"]["list"]> {
  requirePermission(ctx, "pets.health.read");
  let query = planQuery(ctx.db);
  if (input.petId !== undefined) query = query.where("petId", "=", input.petId);
  const page = toPage(await keysetPage(query, { table: "pets_care_plan", orderBy: BY_NAME, query: input }).execute(), input, (row) => row);
  return { items: await toCarePlans(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getCarePlan(ctx: HouseholdContext, input: In["carePlans"]["get"], _t: Translate): Promise<Out["carePlans"]["get"]> {
  requirePermission(ctx, "pets.health.read");
  return view(ctx, input.carePlanId);
}

/** Sin repetir y de la más lejana a la más próxima. */
const leadDays = (days: readonly number[]) => [...new Set(days)].sort((a, b) => b - a);

export const announcePlan = (ctx: HouseholdContext, tx: TenantDb, event: "created" | "updated" | "deleted", pet: PetRow, carePlanId: string) =>
  emit(ctx, `pets.carePlan.${event}`, { petId: pet.id, carePlanId }, { tx, ref: refOf("carePlan", carePlanId), summaryParams: { pet: pet.name } });

export async function createCarePlan(ctx: HouseholdContext, input: In["carePlans"]["create"], _t: Translate): Promise<Out["carePlans"]["create"]> {
  requirePermission(ctx, "pets.health.create");
  return ctx.db.transaction(async (tx) => {
    const pet = await lockCurrentPet(tx, input.petId);
    const settings = await readSettings(tx);
    if (input.templateKey !== undefined && !carePlanTemplates(settings.templateSet, pet.speciesKey).some((template) => template.key === input.templateKey)) throw invalid("templateKey", "Esa plantilla no existe");
    const id = createId();
    await tx
      .insertInto("pets_care_plan")
      .values({
        id,
        petId: pet.id,
        kind: input.kind,
        name: input.name,
        templateKey: input.templateKey ?? null,
        intervalValue: input.intervalValue,
        intervalUnit: input.intervalUnit,
        isRequired: input.isRequired ?? false,
        baselineDoneOn: input.baselineDoneOn ? doneDay(ctx, input.baselineDoneOn, "baselineDoneOn") : null,
        manualDueDate: input.nextDueDate ?? null,
        leadTimeDays: leadDays(input.leadTimeDays ?? settings.defaultLeadTimeDays),
        notes: input.notes ?? null,
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .execute();
    await refreshCarePlans(sourceOf(ctx, tx), pet);
    await announcePlan(ctx, tx, "created", pet, id);
    return view({ ...ctx, db: tx }, id);
  });
}

/** Cambiar el tipo no puede dejar enlazados registros que ya no lo cumplen. */
async function assertKindFits(tx: TenantDb, carePlanId: string, kind: PetCarePlanKind): Promise<void> {
  const [vaccination, dewormings, visit] = await Promise.all([
    tx.selectFrom("pets_vaccination").select("id").where("carePlanId", "=", carePlanId).limit(1).executeTakeFirst(),
    tx.selectFrom("pets_deworming").select("type").distinct().where("carePlanId", "=", carePlanId).execute(),
    tx.selectFrom("pets_vet_visit").select("id").where("carePlanId", "=", carePlanId).limit(1).executeTakeFirst(),
  ]);
  const linked = [...(vaccination ? ["VACCINATION" as const] : []), ...dewormings.map((row) => row.type), ...(visit ? ["VISIT" as const] : [])];
  if (!linked.every((record) => fitsPlan(record, kind))) throw invalid("kind", "La pauta tiene registros de otro tipo");
}

export async function updateCarePlan(ctx: HouseholdContext, input: In["carePlans"]["update"], _t: Translate): Promise<Out["carePlans"]["update"]> {
  requirePermission(ctx, "pets.health.update");
  return ctx.db.transaction(async (tx) => {
    const pet = await lockCurrentPet(tx, (await planOf(tx, input.carePlanId)).petId);
    const row = await planOf(tx, input.carePlanId);
    if (input.kind !== undefined && input.kind !== row.kind) await assertKindFits(tx, row.id, input.kind);
    // Reenviar la fecha calculada no la convierte en una puesta a mano.
    const manualDueDate = input.nextDueDate === undefined || (row.manualDueDate === null && input.nextDueDate === row.nextDueDate) ? row.manualDueDate : input.nextDueDate;
    const changes = changedFields(row, {
      kind: input.kind,
      name: input.name,
      intervalValue: input.intervalValue,
      intervalUnit: input.intervalUnit,
      isRequired: input.isRequired,
      baselineDoneOn: input.baselineDoneOn && input.baselineDoneOn !== row.baselineDoneOn ? doneDay(ctx, input.baselineDoneOn, "baselineDoneOn") : sent(input.baselineDoneOn, row.baselineDoneOn),
      manualDueDate,
      notes: input.notes,
      isActive: input.isActive,
    });
    const leadTimeDays = leadDays(input.leadTimeDays ?? row.leadTimeDays);
    const leadsChanged = input.leadTimeDays !== undefined && leadTimeDays.join() !== row.leadTimeDays.join();
    if (Object.keys(changes).length > 0 || leadsChanged) {
      await tx.updateTable("pets_care_plan").set({ ...changes, ...(leadsChanged ? { leadTimeDays } : {}), updatedAt: ctx.now }).where("id", "=", row.id).execute();
      await refreshCarePlans(sourceOf(ctx, tx), pet, changes.isActive ? { reactivated: row.id } : {});
      await announcePlan(ctx, tx, "updated", pet, row.id);
    }
    return view({ ...ctx, db: tx }, row.id);
  });
}

/** Borra una pauta y su aviso. Sus registros se conservan, sin ella. */
export async function removeCarePlan(ctx: HouseholdContext, input: In["carePlans"]["remove"], _t: Translate): Promise<Out["carePlans"]["remove"]> {
  requirePermission(ctx, "pets.health.delete");
  await ctx.db.transaction(async (tx) => {
    const pet = await lockPet(tx, (await planOf(tx, input.carePlanId)).petId);
    const row = await planOf(tx, input.carePlanId);
    requireDeleteRecord(ctx, row.createdByMemberId);
    await tx.deleteFrom("pets_care_plan").where("id", "=", row.id).execute();
    await announcePlan(ctx, tx, "deleted", pet, row.id);
    await cancelForFrom(sourceOf(ctx, tx), refOf("carePlan", row.id));
  });
  return { id: input.carePlanId, deleted: true };
}
