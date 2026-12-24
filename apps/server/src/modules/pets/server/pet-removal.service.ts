import { countExpenseDocuments, lockCostSource, removeAllocationsFor, removeCost } from "@/core/costs";
import type { TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { removeRotationFrom } from "@/core/rotations";
import { countDocumentsIn, releaseAttachments, removeDocumentsOf } from "./attachment-links";
import { lockCare, settleShared } from "./care-reminders";
import { lockPet, refOf, sourceOf, type PetsEntity } from "./common";
import type { In, Out } from "./contract-types";
import { confirmNameMismatch } from "./errors";
import { settlePolicy } from "./insurance-reminders";
import { dropPolicies, sharedPaymentsOf } from "./insurance.service";
import { hasCurrentPets } from "./routine-reminders";
import { dropServices } from "./service-records.service";
import { removeSuppliesOf } from "./supplies.service";

/**
 * Registros de una mascota con entidad propia: tienen avisos, ficheros o turnos fuera de sus tablas. Una tabla
 * nueva se añade aquí; las que no tienen nada fuera (pesos, tomas, dietas) se van con la clave ajena.
 */
const CHILD_TABLES = {
  vetVisit: "pets_vet_visit",
  medication: "pets_medication",
  carePlan: "pets_care_plan",
  vaccination: "pets_vaccination",
  deworming: "pets_deworming",
  careTask: "pets_care_task",
} as const satisfies Partial<Record<PetsEntity, string>>;
type Child = keyof typeof CHILD_TABLES;
const ATTACHABLE: readonly Child[] = ["vetVisit", "vaccination"];
const REMINDABLE: readonly Child[] = ["vetVisit", "medication", "carePlan", "careTask"];

/** Las pólizas que cubren a la mascota: las que son solo suyas y las que cubren también a otras. */
async function policiesOf(tx: TenantDb, petId: string): Promise<{ own: string[]; shared: string[] }> {
  const links = await tx
    .selectFrom("pets_insurance_policy_pet")
    .select(["policyId", "petId"])
    .where("policyId", "in", (eb) => eb.selectFrom("pets_insurance_policy_pet as covered").select("covered.policyId").where("covered.petId", "=", petId))
    .orderBy("policyId")
    .execute();
  const shared = new Set(links.filter((row) => row.petId !== petId).map((row) => row.policyId));
  return { own: links.map((row) => row.policyId).filter((id) => !shared.has(id)), shared: [...shared] };
}

/** Los documentos que se irían con la mascota y, si se borran, con sus gastos. Solo cuántos (RF-NUC-167 e, RF-GAS-05 CA7). */
export async function documentsLostWithPet(ctx: HouseholdContext, petId: string): Promise<{ documentCount: number; expenseDocumentCount: number }> {
  if (!ctx.can("pets.pet.delete")) return { documentCount: 0, expenseDocumentCount: 0 };
  const { db } = ctx;
  const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((row) => row.id);
  const { own: policies } = await policiesOf(db, petId);
  const payments = await sharedPaymentsOf(db, policies);
  const documentCount = await countDocumentsIn(db, [
    ["pet", [petId]],
    ["vetVisit", ids(await db.selectFrom("pets_vet_visit").select("id").where("petId", "=", petId).execute())],
    ["vaccination", ids(await db.selectFrom("pets_vaccination").select("id").where("petId", "=", petId).execute())],
    ["insurancePolicy", policies],
    ["serviceRecord", [...payments, ...ids(await db.selectFrom("pets_service_record").select("id").where("petId", "=", petId).execute())]],
    ["supplyPurchase", ids(await db.selectFrom("pets_supply_purchase").innerJoin("pets_supply", "pets_supply.id", "pets_supply_purchase.supplyId").select("pets_supply_purchase.id").where("pets_supply.petId", "=", petId).execute())],
  ]);
  const expenseDocumentCount = (await countExpenseDocuments(db, "pets", { subject: refOf("pet", petId) })) + (await countExpenseDocuments(db, "pets", { entityType: "serviceRecord", sourceIds: payments }));
  return { documentCount, expenseDocumentCount };
}

/**
 * Borrado definitivo (RF-MAS-09), también de una que ya no está. Se va con todo lo suyo: registros, costes
 * (sus gastos se quedan en Gastos salvo que se pida borrarlos, y los liquidados siempre), documentos, avisos,
 * turnos y enlaces de ficheros. Los gastos imputados se quedan en Gastos, sin imputar.
 *
 * El orden es el de los bloqueos: mascota → rutinas y pólizas → costes → suministros → documentos → recordatorios.
 */
export async function removePet(ctx: HouseholdContext, input: In["pets"]["remove"], _t: Translate): Promise<Out["pets"]["remove"]> {
  requirePermission(ctx, "pets.pet.delete");
  await ctx.db.transaction(async (tx) => {
    const inside = { ...ctx, db: tx };
    const pet = await lockPet(tx, input.petId);
    if (input.confirmName.trim() !== pet.name.trim()) throw confirmNameMismatch();
    const deleteExpense = input.deleteExpenses === true;
    const ref = refOf("pet", pet.id);
    await lockCare(tx, pet.id);
    const policies = await policiesOf(tx, pet.id);
    const children = new Map<Child, string[]>();
    for (const [type, table] of Object.entries(CHILD_TABLES) as Array<[Child, (typeof CHILD_TABLES)[Child]]>) {
      children.set(type, (await tx.selectFrom(table).select("id").where("petId", "=", pet.id).orderBy("id").forUpdate().execute()).map((row) => row.id));
    }
    const refsOf = (types: readonly Child[]) => types.flatMap((type) => (children.get(type) ?? []).map((id) => refOf(type, id)));

    // Todos los orígenes antes que ningún gasto: quien esté editando uno en Gastos toma primero el suyo.
    const costs = await tx.selectFrom("core_cost").select(["sourceType", "sourceId"]).where("sourceModule", "=", "pets").where("subjectModule", "=", "pets").where("subjectType", "=", "pet").where("subjectId", "=", pet.id).orderBy("sourceType").orderBy("sourceId").execute();
    for (const cost of costs) await lockCostSource(tx, refOf(cost.sourceType as PetsEntity, cost.sourceId));
    // Ni los pagos compartidos de sus pólizas ni las compras de un suministro que antes era de otra están a su nombre.
    const payments = await sharedPaymentsOf(tx, policies.own);
    const services = [...(await tx.selectFrom("pets_service_record").select("id").where("petId", "=", pet.id).execute()).map((row) => row.id), ...payments];
    const purchases = await tx.selectFrom("pets_supply_purchase").innerJoin("pets_supply", "pets_supply.id", "pets_supply_purchase.supplyId").select("pets_supply_purchase.id").where("pets_supply.petId", "=", pet.id).orderBy("pets_supply_purchase.id").execute();
    for (const id of payments) await lockCostSource(tx, refOf("serviceRecord", id));
    for (const { id } of purchases) await lockCostSource(tx, refOf("supplyPurchase", id));
    // Las imputaciones, antes de borrar ningún gasto: quien edite a la vez uno imputado toma su coste antes que lo
    // que asumen los tutores, y borrar un gasto toma eso último.
    await removeAllocationsFor(ctx, ref, { tx });
    for (const visit of refsOf(["vetVisit"])) await removeCost(inside, visit, { deleteExpense });
    await dropServices(ctx, tx, services, deleteExpense);

    // Antes que ningún documento o recordatorio: retirar una propuesta a la lista bloquea el hogar.
    await removeSuppliesOf(ctx, tx, pet.id, deleteExpense);
    await releaseAttachments(ctx, tx, [ref, ...refsOf(ATTACHABLE)]);
    await removeDocumentsOf(ctx, tx, [ref, ...refsOf(ATTACHABLE), ...services.map((id) => refOf("serviceRecord", id))]);
    await dropPolicies(ctx, tx, policies.own);
    const source = sourceOf(ctx, tx);
    for (const child of refsOf(REMINDABLE)) await cancelForFrom(source, child);
    for (const task of refsOf(["careTask"])) await removeRotationFrom(source, task);
    // Lo marcado en una rutina suya lo está para ella, aunque la rutina fuera antes de otra: la clave ajena solo lo soltaría.
    const tasks = children.get("careTask") ?? [];
    if (tasks.length > 0) await tx.deleteFrom("pets_care_log").where("careTaskId", "in", tasks).execute();
    // Las claves ajenas se llevan los demás registros.
    await tx.deleteFrom("pets_pet").where("id", "=", pet.id).execute();

    for (const policyId of policies.shared) await settlePolicy(source, policyId);
    // Era la última de casa: las rutinas de todas se callan.
    if (!(await hasCurrentPets(tx))) await settleShared(source, ctx.household.timezone);
    // Sin su nombre: es lo último que se escribe de ella.
    await emit(ctx, "pets.pet.deleted", { petId: pet.id }, { tx, ref });
  });
  return { id: input.petId, deleted: true };
}
