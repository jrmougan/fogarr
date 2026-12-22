import { sql } from "kysely";
import { SIMILAR_COST_DAYS, type Cost, type CostAllocateInput, type CostDeallocateInput, type CostSimilarInput, type CostTargetListInput, type Page, type ResolvedEntity, type SimilarCost } from "@fogarr/core/contract";
import { COST_ALLOCATION_ERRORS, COST_PROVIDER, COST_PROVIDER_ENTITY, entityRefKey, ForbiddenError, isModuleId, NotFoundError, PolicyError, type EntityRef } from "@fogarr/core/kernel";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { sumInt, type TenantDb } from "@/core/db";
import { resolveEntities } from "@/core/entities";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission, requireWritable } from "@/core/permissions";
import { costsConfig, costSubjectLockKey } from "./config";
import { activeProvider, allResolve, announceAllocation, dropCost, emitCost, entityDefOf, expenseSource, findBySource, lockHousehold, providerInactive, requireSubjects, subjectOf, toCost, writing, type CostRange, type CostRow } from "./costs.service";

// «Imputar a» (RF-NUC-174; docs/cambios/2026-12-20-imputar-gasto.md): asociar un gasto YA CREADO a
// una entidad de un módulo. El coste que nace tiene por ORIGEN el propio gasto y por sujeto la
// entidad elegida: el módulo no crea ningún registro. El índice único del origen es lo que impide
// imputar un gasto a dos entidades. Existe mientras exista el gasto: al borrarlo se borra con él
// (`syncFromProvider`). Lo demás son las reglas de cualquier coste enlazado.
//
// BLOQUEOS: clave del origen → gasto → hogar → clave del destino → coste. Borrar una entidad toma
// la clave del destino DESPUÉS de su propia fila; aquí la entidad solo se lee, así que no hay ciclo.

const DEFAULT_TARGETS = 20;

const allocationError = (code: keyof typeof COST_ALLOCATION_ERRORS) => new PolicyError(code, COST_ALLOCATION_ERRORS[code].message);
const sameRef = (a: EntityRef, b: EntityRef) => entityRefKey(a) === entityRefKey(b);

/** Permisos para registrar costes en una entidad que admite gastos imputados, o `null` si no los admite. */
function targetPermissions(ref: Pick<EntityRef, "moduleId" | "entityType">): string[] | null {
  const read = costsConfig().descriptors.find((descriptor) => descriptor.id === ref.moduleId)?.costs?.readPermission;
  const write = entityDefOf(ref)?.costAllocationPermission;
  return read === undefined || write === undefined ? null : [read, write];
}

/** 404 si no existe, no es de este hogar, el miembro no la ve o no admite gastos; 403 si la ve pero no puede registrar costes. */
async function requireTarget(ctx: HouseholdContext, subject: EntityRef): Promise<void> {
  const permissions = targetPermissions(subject);
  if (!permissions || !(await allResolve(ctx, [subject]))) throw new NotFoundError("No encontrado");
  for (const permission of permissions) requirePermission(ctx, permission);
}

/** Dejar una entidad exige lo mismo que imputarle. De un gasto que sí ve, no se le dice a cuál. */
async function requireCurrentTarget(ctx: HouseholdContext, current: CostRow): Promise<void> {
  try {
    await requireTarget(ctx, subjectOf(current));
  } catch (error) {
    if (error instanceof NotFoundError) throw new ForbiddenError("No puedes cambiar a qué está imputado este gasto");
    throw error;
  }
}

/** Compara y sustituye: `undefined` no comprueba nada; `null`, que no estuviera imputado. */
function assertExpected(expected: EntityRef | null | undefined, current: CostRow | undefined): void {
  if (expected === undefined) return;
  const matches = expected === null ? !current : current !== undefined && sameRef(expected, subjectOf(current));
  if (!matches) throw allocationError("COST_ALLOCATION_CONFLICT");
}

/** `contract.core.costs.targets`: solo lo que el miembro ve y donde puede registrar costes. Lo que no, ni aparece. */
export async function listCostTargets(ctx: HouseholdContext, input: CostTargetListInput): Promise<Page<ResolvedEntity>> {
  requirePermission(ctx, "core.household.read");
  const refs: EntityRef[] = [];
  if (await activeProvider(ctx.db)) {
    for (const descriptor of costsConfig().descriptors) {
      if (!isModuleId(descriptor.id) || !ctx.canAccessModule(descriptor.id)) continue;
      for (const { type } of descriptor.entities) {
        const permissions = targetPermissions({ moduleId: descriptor.id, entityType: type });
        const load = permissions?.every((permission) => ctx.can(permission)) ? costsConfig().targets(descriptor.id) : undefined;
        if (!load) continue;
        const ids = await (await load()).search(ctx, { entityType: type, query: input.q ?? "", limit: input.limit ?? DEFAULT_TARGETS });
        for (const entityId of ids) refs.push({ moduleId: descriptor.id, entityType: type, entityId });
      }
    }
  }
  // El resolutor de cada módulo pone el título y vuelve a aplicar su visibilidad.
  return refs.length > 0 ? resolveEntities(ctx, { refs }) : { items: [], nextCursor: null };
}

const MAX_SIMILAR = 5;

/**
 * `contract.core.costs.similar`: registros propios de la entidad con el mismo importe y una fecha
 * cercana, los más próximos primero. Quien no ve los costes de la entidad recibe 404 o 403, y un
 * registro que el miembro no puede abrir se omite. Solo informa: no bloquea la imputación.
 */
export async function similarCosts(ctx: HouseholdContext, input: CostSimilarInput): Promise<{ items: SimilarCost[] }> {
  requirePermission(ctx, "core.household.read");
  const subject = { moduleId: input.subjectModule, entityType: input.subjectType, entityId: input.subjectId } as EntityRef;
  await requireSubjects(ctx, [subject]);
  const near = (days: number) => addToPlainDate(input.date, { days });
  const rows = await ctx.db
    .selectFrom("core_cost")
    .select(["sourceModule", "sourceType", "sourceId", "amountCents", "currency", "date"])
    .where("subjectModule", "=", subject.moduleId)
    .where("subjectType", "=", subject.entityType)
    .where("subjectId", "=", subject.entityId)
    .where("sourceModule", "<>", COST_PROVIDER.moduleId)
    .where("amountCents", "=", input.amountCents)
    .where("date", ">=", near(-SIMILAR_COST_DAYS))
    .where("date", "<=", near(SIMILAR_COST_DAYS))
    .orderBy("id")
    .limit(100)
    .execute();
  if (rows.length === 0) return { items: [] };
  const found = rows.map((row) => ({ row, ref: { moduleId: row.sourceModule, entityType: row.sourceType, entityId: row.sourceId } as EntityRef }));
  const visible = new Map((await resolveEntities(ctx, { refs: found.map(({ ref }) => ref) })).items.map((item) => [entityRefKey(item.ref as EntityRef), item]));
  const distance = (date: string) => Math.abs(Date.parse(date) - Date.parse(input.date));
  return {
    items: found
      .flatMap(({ row, ref }) => {
        const source = visible.get(entityRefKey(ref));
        return source ? [{ source, amountCents: row.amountCents, currency: row.currency, date: row.date }] : [];
      })
      .sort((a, b) => distance(a.date) - distance(b.date))
      .slice(0, MAX_SIMILAR),
  };
}

/**
 * `contract.core.costs.allocate`: imputa el gasto a una entidad o cambia a cuál. Repetirlo con la
 * misma no hace nada. Exige poder editar ESE gasto (hogar activo incluido) y registrar costes en el
 * destino y, si ya estaba imputado, también en la entidad que deja. Al destino no pasa ningún
 * adjunto: quien solo ve el módulo no ve el ticket.
 */
export async function allocateCost(ctx: HouseholdContext, input: CostAllocateInput, t: Translate): Promise<Cost> {
  requireWritable(ctx);
  requirePermission(ctx, "core.household.read");
  const { expenseId, subject, expectedSubject } = input;
  const source = expenseSource(expenseId);
  return writing(ctx, source, async (ctx) => {
    const active = await activeProvider(ctx.db);
    if (!active) throw providerInactive();
    const expense = await active.provider.claim(ctx, expenseId);
    await lockHousehold(ctx.db);
    await ctx.db.lockKey(costSubjectLockKey(subject));
    await requireTarget(ctx, subject);
    if (expense.origin) throw allocationError("EXPENSE_HAS_ORIGIN");

    const current = await findBySource(ctx.db, source, { lock: true });
    if (current?.status === "LINKED" && sameRef(subjectOf(current), subject)) return toCost(ctx, current, t);
    // Antes que `expectedSubject`: a quien no ve el destino actual no se le confirma cuál es.
    if (current) await requireCurrentTarget(ctx, current);
    assertExpected(expectedSubject, current);
    if (current) await dropCost(ctx, current, "PROVIDER");
    const { amountCents, currency, date, description, paidByMemberId } = expense;
    const row = await ctx.db
      .insertInto("core_cost")
      .values({
        id: createId(),
        sourceModule: source.moduleId,
        sourceType: source.entityType,
        sourceId: source.entityId,
        subjectModule: subject.moduleId,
        subjectType: subject.entityType,
        subjectId: subject.entityId,
        providerModule: active.moduleId,
        providerRefId: expenseId,
        amountCents,
        currency,
        date,
        description,
        paidByMemberId,
        status: "LINKED",
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await emitCost(ctx, "core.cost.recorded", row, "PROVIDER");
    await announceAllocation(ctx, "core.cost.allocated", row);
    return toCost(ctx, row, t);
  });
}

/**
 * `contract.core.costs.deallocate`: el gasto se queda como estaba y la entidad deja de contarlo.
 * Repetirlo no hace nada. Exige lo mismo que cambiarla.
 */
export async function deallocateCost(ctx: HouseholdContext, input: CostDeallocateInput): Promise<{ expenseId: string }> {
  requireWritable(ctx);
  requirePermission(ctx, "core.household.read");
  const { expenseId, expectedSubject } = input;
  return writing(ctx, expenseSource(expenseId), async (ctx) => {
    const active = await activeProvider(ctx.db);
    if (!active) throw providerInactive();
    await active.provider.claim(ctx, expenseId);
    await lockHousehold(ctx.db);
    const current = await findBySource(ctx.db, expenseSource(expenseId), { lock: true });
    if (!current) return { expenseId };
    await requireCurrentTarget(ctx, current);
    assertExpected(expectedSubject, current);
    await dropCost(ctx, current, "PROVIDER");
    await announceAllocation(ctx, "core.cost.deallocated", current);
    return { expenseId };
  });
}

/**
 * La entidad se borra: sus gastos imputados se conservan, ya sin imputar. Lo llama el módulo en la
 * transacción que la borra, en todo tipo con `costAllocationPermission`. No depende de que Gastos
 * esté activo ni del estado del hogar.
 */
export async function removeAllocationsFor(ctx: HouseholdContext, subject: EntityRef, { tx }: { tx: TenantDb }): Promise<void> {
  await tx.lockKey(costSubjectLockKey(subject));
  const rows = await tx
    .selectFrom("core_cost")
    .selectAll()
    .where("sourceModule", "=", COST_PROVIDER.moduleId)
    .where("subjectModule", "=", subject.moduleId)
    .where("subjectType", "=", subject.entityType)
    .where("subjectId", "=", subject.entityId)
    .orderBy("id")
    .forUpdate()
    .execute();
  for (const row of rows) await dropCost({ ...ctx, db: tx }, row, "MODULE");
}

/** A qué está imputado cada uno de estos gastos. Sin mirar quién lo lee: de eso se ocupa quien lo pinta. */
export async function allocationsOf(db: TenantDb, expenseIds: readonly string[]): Promise<Map<string, EntityRef>> {
  if (expenseIds.length === 0) return new Map();
  const rows = await db
    .selectFrom("core_cost")
    .select(["sourceId", "subjectModule", "subjectType", "subjectId"])
    .where("sourceModule", "=", COST_PROVIDER.moduleId)
    .where("sourceType", "=", COST_PROVIDER_ENTITY)
    .where("sourceId", "in", expenseIds)
    .execute();
  return new Map(rows.map((row) => [row.sourceId, { moduleId: row.subjectModule, entityType: row.subjectType, entityId: row.subjectId } as EntityRef]));
}

/**
 * Lo imputado desde Gastos a las entidades de un tipo, por entidad y año, para los informes de su
 * módulo (`sumCostsBySubject` suma además lo que registra el propio módulo). El permiso lo comprueba quien llama.
 */
export async function sumAllocatedCosts(
  ctx: HouseholdContext,
  subject: Pick<EntityRef, "moduleId" | "entityType">,
  filter: CostRange & { entityId?: string | undefined } = {},
): Promise<Array<{ entityId: string; year: number; totalCents: number }>> {
  let query = ctx.db.selectFrom("core_cost").where("sourceModule", "=", COST_PROVIDER.moduleId).where("subjectModule", "=", subject.moduleId).where("subjectType", "=", subject.entityType);
  if (filter.entityId !== undefined) query = query.where("subjectId", "=", filter.entityId);
  if (filter.from !== undefined) query = query.where("date", ">=", filter.from);
  if (filter.to !== undefined) query = query.where("date", "<=", filter.to);
  return query
    .select((eb) => ["subjectId as entityId", sql<number>`extract(year from ${eb.ref("date")})::int`.as("year"), sumInt(eb, "amountCents").as("totalCents")])
    .groupBy(["subjectId", "year"])
    .execute();
}
