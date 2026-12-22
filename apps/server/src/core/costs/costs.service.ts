import type { Selectable } from "kysely";
import { COST_DESCRIPTION_MAX, COST_LINK_MAX, type Cost, type CostLinkInput, type CostLinkOutput, type CostListInput, type CostSummary, type CostWarningReason, type Page } from "@fogarr/core/contract";
import { COST_EXPENSE_FIXED, COST_LOCKED_ERRORS, COST_PROVIDER, COST_PROVIDER_ENTITY, entityRefKey, ForbiddenError, isAllocatedCost, isDomainError, isModuleId, NotFoundError, PolicyError, ValidationError, type CostLockedCode, type EntityRef } from "@fogarr/core/kernel";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { listFor } from "@/core/attachments";
import { keysetPage, sumInt, toPage, type DB, type TenantDb } from "@/core/db";
import { countDocumentsOf } from "@/core/documents";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { CostProvider, CostRecord, CostSharedFields, HouseholdContext } from "@/core/kernel";
import { requirePermission, requireWritable } from "@/core/permissions";
import { costLockKey, costsConfig } from "./config";

// Costes de los módulos y su «gasto asociado» (02-arquitectura-modular.md, apartado 6.8;
// docs/cambios/2026-12-20-costes-y-gasto-asociado.md; RF-NUC-126 a RF-NUC-129).
//
// PERMISOS. `recordCost`, `updateCost`, `removeCost`, `getCostFor`, `listCostsBySubject` y
// `sumCostsBySubject` los llama el módulo de origen, que comprueba ANTES el permiso sobre su
// entidad (como con `link` de los adjuntos): aquí solo se comprueba que la entidad es de este
// hogar. Las dos rutas, `listCosts` y `linkCosts`, comprueban el suyo.
//
// BLOQUEOS. Toda escritura toma primero la clave del ORIGEN (`lockCostSource`), también la
// edición de un gasto enlazado en Gastos antes de bloquear el gasto. Por eso aquí se puede
// escribir la fila de `core_cost` ANTES de llamar al proveedor (que bloquea el gasto) aunque
// Gastos llegue a ella después: las dos direcciones nunca coinciden sobre el mismo coste. El
// hogar se bloquea con `FOR KEY SHARE`, que no choca consigo mismo: tomarlo antes que el gasto
// tampoco cierra un ciclo.

export interface RecordCostInput {
  source: EntityRef;
  subject: EntityRef;
  amountCents: number;
  date: string;
  description: string;
  paidByMemberId?: string | undefined;
  categoryHint?: string | undefined;
  /**
   * Coste nuevo: por defecto, `true` si Gastos está activo. Coste ya registrado: solo `true`
   * explícito crea el gasto que le falta; `false` no desenlaza el que tiene.
   */
  createExpense?: boolean | undefined;
}
export type CostPatch = Partial<Pick<RecordCostInput, "amountCents" | "date" | "description" | "categoryHint" | "createExpense">> & { paidByMemberId?: string | null | undefined };
/** Fechas civiles, las dos incluidas. */
export type CostRange = { from?: string | undefined; to?: string | undefined };
export type ProviderChange = Partial<CostSharedFields> | { deleted: true };

export type CostRow = Selectable<DB["core_cost"]>;
/** Lo que se puede cambiar de un coste ya registrado. */
type CostFields = Pick<CostRow, "amountCents" | "date" | "description" | "categoryHint" | "paidByMemberId" | "subjectModule" | "subjectType" | "subjectId">;

const AMOUNT_MAX = 2_147_483_647;
const SHARED_FIELDS = ["amountCents", "date", "description", "paidByMemberId"] as const;

// ---------------------------------------------------------------------------------------
// Validación

const invalid = (field: string, message: string) => new ValidationError(message, { field });

function assertAmount(amountCents: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0 || amountCents > AMOUNT_MAX) throw invalid("amountCents", "Importe no válido");
}
function assertDate(date: string, field = "date"): void {
  if (!isPlainDate(date)) throw invalid(field, "Fecha no válida");
}
function cleanDescription(value: string): string {
  const description = value.trim();
  if (description.length < 1 || description.length > COST_DESCRIPTION_MAX) throw invalid("description", "Descripción no válida");
  return description;
}
function assertRange(range: CostRange): void {
  if (range.from !== undefined) assertDate(range.from, "from");
  if (range.to !== undefined) assertDate(range.to, "to");
}

export const entityDefOf = (ref: Pick<EntityRef, "moduleId" | "entityType">) =>
  costsConfig().descriptors.find((descriptor) => descriptor.id === ref.moduleId)?.entities.find((entity) => entity.type === ref.entityType);

/**
 * ¿Existen en ESTE hogar y las ve el miembro? Lo decide el resolutor del módulo, que consulta
 * con `ctx.db`: una entidad de otro hogar no se resuelve, igual que una inexistente. Todas las
 * referencias son del mismo módulo y tipo.
 */
export async function allResolve(ctx: HouseholdContext, refs: readonly [EntityRef, ...EntityRef[]]): Promise<boolean> {
  const { moduleId, entityType } = refs[0];
  if (!isModuleId(moduleId) || !ctx.canAccessModule(moduleId) || !entityDefOf(refs[0])) return false;
  const load = costsConfig().resolver(moduleId, entityType);
  if (!load) return false;
  const ids = [...new Set(refs.map((ref) => ref.entityId))];
  const resolved = new Set((await (await load())(ctx, ids)).map((item) => item.id));
  return ids.every((id) => resolved.has(id));
}

async function assertEntities(ctx: HouseholdContext, source: EntityRef, subject: EntityRef): Promise<void> {
  if (!entityDefOf(source)?.costable || !(await allResolve(ctx, [source]))) throw invalid("source", "La entidad no admite costes o no es de este hogar");
  if (subject.moduleId !== source.moduleId || !(await allResolve(ctx, [subject]))) throw invalid("subject", "La entidad no es de este hogar");
}

/** Visibilidad de los costes imputados a unas entidades: 404 si alguna no se ve; 403 sin el permiso del módulo. */
export async function requireSubjects(ctx: HouseholdContext, subjects: readonly EntityRef[]): Promise<void> {
  const groups = new Map<string, [EntityRef, ...EntityRef[]]>();
  for (const subject of subjects) {
    const key = `${subject.moduleId}:${subject.entityType}`;
    const group = groups.get(key);
    if (group) group.push(subject);
    else groups.set(key, [subject]);
  }
  const permissions = new Set<string>();
  for (const group of groups.values()) {
    const permission = costsConfig().descriptors.find((descriptor) => descriptor.id === group[0].moduleId)?.costs?.readPermission;
    if (!permission || !(await allResolve(ctx, group))) throw new NotFoundError("No encontrado");
    permissions.add(permission);
  }
  for (const permission of permissions) requirePermission(ctx, permission);
}

/**
 * Congela la pertenencia al hogar hasta el final de la transacción: una baja toma el hogar con
 * `FOR UPDATE` (como explica `lockActiveMembers` de Gastos) y espera. Va antes de leer miembros
 * y de insertar, cuya clave ajena bloquearía el hogar después de los miembros.
 */
export async function lockHousehold(tx: TenantDb): Promise<void> {
  await tx.selectFrom("core_household").select("id").forKeyShare().execute();
}

async function assertActiveMember(tx: TenantDb, memberId: string): Promise<void> {
  const member = await tx.selectFrom("core_member").select("id").where("id", "=", memberId).where("status", "=", "ACTIVE").executeTakeFirst();
  if (!member) throw invalid("paidByMemberId", "Quien paga no es un miembro activo del hogar");
}

// ---------------------------------------------------------------------------------------
// Filas

/** El origen de un coste nacido de imputar un gasto ya creado (RF-NUC-174): el propio gasto. */
export const expenseSource = (expenseId: string): EntityRef => ({ moduleId: COST_PROVIDER.moduleId, entityType: COST_PROVIDER_ENTITY, entityId: expenseId });

const sourceOf = (row: CostRow) => ({ moduleId: row.sourceModule, entityType: row.sourceType, entityId: row.sourceId }) as EntityRef;
export const subjectOf = (row: CostRow) => ({ moduleId: row.subjectModule, entityType: row.subjectType, entityId: row.subjectId }) as EntityRef;

/** `lock` bloquea la fila: solo con el gasto y el hogar ya bloqueados. Hace falta si puede ser de un gasto imputado, que se borra con su entidad sin la clave del origen. */
export async function findBySource(db: TenantDb, source: EntityRef, { lock = false } = {}): Promise<CostRow | undefined> {
  const query = db
    .selectFrom("core_cost")
    .selectAll()
    .where("sourceModule", "=", source.moduleId)
    .where("sourceType", "=", source.entityType)
    .where("sourceId", "=", source.entityId);
  return (lock ? query.forUpdate() : query).executeTakeFirst();
}

function bySubject(db: TenantDb, subject: EntityRef, range: CostRange = {}, sourceModule?: string) {
  let query = db
    .selectFrom("core_cost")
    .where("subjectModule", "=", subject.moduleId)
    .where("subjectType", "=", subject.entityType)
    .where("subjectId", "=", subject.entityId);
  if (range.from !== undefined) query = query.where("date", ">=", range.from);
  if (range.to !== undefined) query = query.where("date", "<=", range.to);
  if (sourceModule !== undefined) query = query.where("sourceModule", "=", sourceModule);
  return query;
}

async function write(ctx: HouseholdContext, row: CostRow, changes: Partial<CostFields & Pick<CostRow, "status" | "providerModule" | "providerRefId">>): Promise<CostRow> {
  const set = { ...changes, updatedAt: ctx.now };
  await ctx.db.updateTable("core_cost").set(set).where("id", "=", row.id).execute();
  return { ...row, ...set };
}

const UNLINK = { status: "UNLINKED", providerModule: null, providerRefId: null } as const;

export async function emitCost(ctx: HouseholdContext, name: "core.cost.recorded" | "core.cost.updated" | "core.cost.removed" | "core.cost.detached", row: CostRow, origin: "MODULE" | "PROVIDER"): Promise<void> {
  await emit(ctx, name, { costId: row.id, source: sourceOf(row), subject: subjectOf(row), amountCents: row.amountCents, origin });
}

/** Actividad de imputar o dejar de imputar (RF-NUC-174): cuelga del gasto y nombra solo el módulo. */
export async function announceAllocation(ctx: HouseholdContext, event: "core.cost.allocated" | "core.cost.deallocated", row: CostRow): Promise<void> {
  const source = expenseSource(row.sourceId);
  const subject = subjectOf(row);
  const nameKey = costsConfig().descriptors.find((descriptor) => descriptor.id === subject.moduleId)?.nameKey ?? subject.moduleId;
  await emit(ctx, event, { costId: row.id, source, subject }, { tx: ctx.db, ref: source, summaryParams: { description: row.description, module: { i18n: nameKey } } });
}

export async function dropCost(ctx: HouseholdContext, row: CostRow, origin: "MODULE" | "PROVIDER"): Promise<void> {
  await ctx.db.deleteFrom("core_cost").where("id", "=", row.id).execute();
  await emitCost(ctx, "core.cost.removed", row, origin);
}

/** Abre (o se une a) la transacción y toma la clave del origen: lo primero de toda escritura. */
export function writing<T>(ctx: HouseholdContext, source: EntityRef, run: (ctx: HouseholdContext) => Promise<T>): Promise<T> {
  return ctx.db.transaction(async (tx) => {
    await lockCostSource(tx, source);
    return run({ ...ctx, db: tx });
  });
}

/** Serializa las escrituras de un coste. Gastos lo llama antes de bloquear un gasto con procedencia. */
export async function lockCostSource(tx: TenantDb, source: EntityRef): Promise<void> {
  await tx.lockKey(costLockKey(source));
}

// ---------------------------------------------------------------------------------------
// Proveedor

export interface ActiveProvider {
  moduleId: string;
  provider: CostProvider;
}

/**
 * El proveedor, si está activo en el hogar AHORA (leído en la transacción). Que el miembro no
 * tenga acceso a Gastos no lo hace inactivo: eso lo rechaza el proveedor (`FORBIDDEN`).
 */
export async function activeProvider(db: TenantDb): Promise<ActiveProvider | null> {
  const { provider, disabledModules } = costsConfig();
  if (!provider || disabledModules.includes(provider.moduleId)) return null;
  const row = await db.selectFrom("core_household_module").select("enabled").where("moduleId", "=", provider.moduleId).executeTakeFirst();
  return row?.enabled ? { moduleId: provider.moduleId, provider: await provider.load() } : null;
}

interface Rejection {
  reason: "POLICY" | "FORBIDDEN" | "INVALID";
  error: PolicyError | ForbiddenError;
}

/** Llama al proveedor en un punto de guardado: si RECHAZA, se deshace solo lo suyo. Cualquier otro error se propaga. */
async function attempt<T>(tx: TenantDb, run: () => Promise<T>): Promise<{ value: T } | { rejection: Rejection }> {
  try {
    return { value: await tx.savepoint(run) };
  } catch (error) {
    if (error instanceof PolicyError) return { rejection: { reason: error.code === COST_EXPENSE_FIXED ? "INVALID" : "POLICY", error } };
    if (error instanceof ForbiddenError) return { rejection: { reason: "FORBIDDEN", error } };
    throw error;
  }
}

/**
 * Crea el gasto de un coste sin enlazar y lo enlaza. Sin pagador, paga el miembro actual. Si ya
 * había un gasto con ese origen (RF-NUC-127), se reutiliza con el importe, la fecha y el pagador
 * del coste, sin pisar su descripción. El coste se enlaza ANTES de ese cambio, para que el aviso
 * de vuelta de Gastos (`syncFromProvider`) lo encuentre ya con los mismos valores y no haga nada.
 */
async function linkRow(ctx: HouseholdContext, active: ActiveProvider, row: CostRow): Promise<{ row: CostRow } | { rejection: Rejection }> {
  const paidByMemberId = row.paidByMemberId ?? ctx.member.id;
  const { id, amountCents, currency, date, description, categoryHint } = row;
  const attachmentIds = await receiptIdsOf(ctx, sourceOf(row));
  const record: CostRecord = { id, source: sourceOf(row), subject: subjectOf(row), amountCents, currency, date, description, categoryHint, paidByMemberId };
  const outcome = await attempt(ctx.db, async () => {
    const created = await active.provider.create(ctx, record, attachmentIds);
    const linked = await write(ctx, row, { status: "LINKED", providerModule: active.moduleId, providerRefId: created.providerRefId, paidByMemberId });
    if (created.existed) await active.provider.update(ctx, created.providerRefId, { amountCents, date, paidByMemberId });
    return linked;
  });
  return "rejection" in outcome ? outcome : { row: outcome.value };
}

/**
 * La factura o el ticket del origen: los adjuntos enlazados con los papeles que declara su módulo
 * (`costReceiptRoles`). Nunca los demás: en el gasto los vería quien solo tiene acceso a Gastos.
 * En un alta, el módulo los enlaza a su entidad ANTES de registrar el coste.
 */
async function receiptIdsOf(ctx: HouseholdContext, source: EntityRef): Promise<string[]> {
  const roles = entityDefOf(source)?.costReceiptRoles ?? [];
  if (!isModuleId(source.moduleId) || !ctx.canAccessModule(source.moduleId)) return [];
  const ids = new Set<string>();
  for (const role of roles) for (const attachment of await listFor(ctx, source, role)) ids.add(attachment.id);
  return [...ids];
}

/** Filas a `Cost`, con una sola llamada al proveedor para pintar los gastos de todas. */
async function toCosts(ctx: HouseholdContext, rows: readonly CostRow[], t: Translate): Promise<Cost[]> {
  const refs = rows.flatMap((row) => (row.status === "LINKED" && row.providerRefId !== null ? [row.providerRefId] : []));
  const active = refs.length > 0 ? await activeProvider(ctx.db) : null;
  const described = new Map(active ? (await active.provider.describe(ctx, refs, t)).map((item) => [item.providerRefId, item]) : []);
  const absolute = (href: string) => `/h/${ctx.householdId}${href}`;
  return rows.map((row) => {
    const link = row.status === "LINKED" && row.providerRefId !== null ? described.get(row.providerRefId) : undefined;
    return {
      id: row.id,
      source: sourceOf(row),
      subject: subjectOf(row),
      amountCents: row.amountCents,
      currency: row.currency,
      date: row.date,
      description: row.description,
      categoryHint: row.categoryHint,
      paidByMemberId: row.paidByMemberId,
      status: row.status,
      link: link ? { href: absolute(link.href), editHref: link.editHref === null ? null : absolute(link.editHref), settled: link.settled, splitSummary: link.splitSummary, documentCount: link.documentCount } : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export async function toCost(ctx: HouseholdContext, row: CostRow, t: Translate, reason?: CostWarningReason): Promise<Cost> {
  const [cost] = await toCosts(ctx, [row], t);
  return { ...(cost as Cost), ...(reason ? { warning: { code: "COST_NOT_LINKED" as const, reason } } : {}) };
}

// ---------------------------------------------------------------------------------------
// Escrituras de los módulos de origen

/**
 * Registra el coste de una entidad, o actualiza el que ya tiene (idempotente por `source`). Se
 * llama dentro de la transacción del módulo (`{ ...ctx, db: tx }`) y con el permiso sobre la
 * entidad ya comprobado.
 *
 * NO lanza si Gastos rechaza el gasto (hogar archivado o saldando, miembro sin permiso): guarda
 * el coste sin enlazar y lo dice en `warning` (RF-NUC-129). Cualquier otro error del proveedor
 * se propaga y revierte la operación del módulo.
 */
export async function recordCost(ctx: HouseholdContext, input: RecordCostInput, t: Translate): Promise<Cost> {
  assertAmount(input.amountCents);
  assertDate(input.date);
  const description = cleanDescription(input.description);
  return writing(ctx, input.source, async (ctx) => {
    await assertEntities(ctx, input.source, input.subject);
    const { source, subject, amountCents, date, paidByMemberId, categoryHint, createExpense } = input;
    const current = await findBySource(ctx.db, source);
    if (current) {
      const patch = { amountCents, date, description, paidByMemberId, categoryHint, subjectModule: subject.moduleId, subjectType: subject.entityType, subjectId: subject.entityId };
      return change(ctx, current, patch, createExpense === true, t);
    }

    await lockHousehold(ctx.db);
    if (paidByMemberId !== undefined) await assertActiveMember(ctx.db, paidByMemberId);
    let row: CostRow = await ctx.db
      .insertInto("core_cost")
      .values({
        id: createId(),
        sourceModule: source.moduleId,
        sourceType: source.entityType,
        sourceId: source.entityId,
        subjectModule: subject.moduleId,
        subjectType: subject.entityType,
        subjectId: subject.entityId,
        amountCents,
        currency: ctx.household.currency,
        date,
        description,
        categoryHint: categoryHint ?? null,
        paidByMemberId: paidByMemberId ?? null,
        status: "UNLINKED",
        createdByMemberId: ctx.member.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    let reason: CostWarningReason | undefined;
    const active = createExpense !== false && amountCents > 0 ? await activeProvider(ctx.db) : null;
    if (active) {
      const outcome = await linkRow(ctx, active, row);
      if ("rejection" in outcome) reason = outcome.rejection.reason;
      else row = outcome.row;
    }
    await emitCost(ctx, "core.cost.recorded", row, "MODULE");
    return toCost(ctx, row, t, reason);
  });
}

/** Cambia el coste de una entidad; 404 si no tiene. Mismas reglas que `recordCost` sobre uno ya registrado. */
export async function updateCost(ctx: HouseholdContext, source: EntityRef, patch: CostPatch, t: Translate): Promise<Cost> {
  const { createExpense, ...fields } = patch;
  if (fields.amountCents !== undefined) assertAmount(fields.amountCents);
  if (fields.date !== undefined) assertDate(fields.date);
  const description = fields.description === undefined ? undefined : cleanDescription(fields.description);
  return writing(ctx, source, async (ctx) => {
    const current = await findBySource(ctx.db, source);
    if (!current) throw new NotFoundError("Coste no encontrado");
    return change(ctx, current, { ...fields, description }, createExpense === true, t);
  });
}

const locked = (code: CostLockedCode) => new PolicyError(code, COST_LOCKED_ERRORS[code].message);

function lockedCode(ctx: HouseholdContext, reason: Rejection["reason"]): CostLockedCode {
  if (reason === "FORBIDDEN") return "COST_LOCKED_FORBIDDEN";
  if (reason === "INVALID") return "COST_LOCKED_SPLIT";
  return ctx.household.status === "ARCHIVED" ? "COST_LOCKED_ARCHIVED" : "COST_LOCKED_SETTLING";
}

async function ignoringRejection(run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (!isDomainError(error)) throw error;
  }
}

/**
 * Cambia un coste existente, con la clave del origen ya tomada. Lo que no viene (`undefined`) no
 * cambia; si nada cambia de valor, ni escribe ni emite. `createExpense`: se ha pedido el gasto de un
 * coste que no lo tiene.
 *
 * Un coste enlazado y su gasto NUNCA dicen cosas distintas (RF-NUC-128): si Gastos no admite el
 * nuevo importe, fecha o pagador, lanza `COST_LOCKED_*` y no se guarda nada. Lo demás se guarda
 * siempre. Única excepción: con Gastos desactivado nadie podría arreglarlo, así que el coste se
 * guarda y se desenlaza, con aviso (RF-NUC-126).
 */
async function change(
  ctx: HouseholdContext,
  current: CostRow,
  patch: { [K in keyof CostFields]?: CostFields[K] | undefined },
  createExpense: boolean,
  t: Translate,
): Promise<Cost> {
  const linked = current.status === "LINKED";
  const changes = Object.fromEntries(
    Object.entries(patch).filter(([key, value]) => value !== undefined && value !== current[key as keyof CostFields]),
  ) as Partial<CostFields>;
  // Un gasto siempre tiene pagador: en un coste enlazado no se puede vaciar.
  if (linked && changes.paidByMemberId === null) delete changes.paidByMemberId;
  if (changes.paidByMemberId) {
    await lockHousehold(ctx.db);
    await assertActiveMember(ctx.db, changes.paidByMemberId);
  }

  const save = async () => (Object.keys(changes).length > 0 ? write(ctx, current, changes) : current);
  let row: CostRow;
  let reason: CostWarningReason | undefined;
  if (linked) {
    const { amountCents, date, paidByMemberId } = changes;
    const sameExpense = amountCents === undefined && date === undefined && !paidByMemberId;
    const active = await activeProvider(ctx.db);
    const refId = active && active.moduleId === current.providerModule ? current.providerRefId : null;
    if (!active || refId === null) {
      row = await save();
      if (!sameExpense) {
        reason = "INACTIVE";
        row = await write(ctx, row, UNLINK);
      }
    } else if (sameExpense) {
      row = await save();
      const { description } = changes;
      // La descripción del gasto puede diferir: si Gastos no la admite, se queda la suya.
      if (description !== undefined) await ignoringRejection(() => ctx.db.savepoint(() => active.provider.update(ctx, refId, { description })));
    } else {
      if (amountCents === 0) throw locked("COST_LOCKED_ZERO");
      // Solo viaja lo que cambia. El coste se escribe antes: el aviso de vuelta de Gastos
      // (`syncFromProvider`) no encuentra nada que cambiar ni repite el evento. Los dos, en el mismo
      // punto de guardado: aunque el módulo capturase el error, no quedaría uno sin el otro.
      const shared = Object.fromEntries(SHARED_FIELDS.flatMap((key) => (changes[key] === undefined ? [] : [[key, changes[key]]]))) as Partial<CostSharedFields>;
      const outcome = await attempt(ctx.db, async () => {
        const saved = await save();
        await active.provider.update(ctx, refId, shared);
        return saved;
      });
      if ("rejection" in outcome) throw locked(lockedCode(ctx, outcome.rejection.reason));
      row = outcome.value;
    }
  } else {
    row = await save();
    const active = createExpense && row.amountCents > 0 ? await activeProvider(ctx.db) : null;
    if (active) {
      await lockHousehold(ctx.db);
      const outcome = await linkRow(ctx, active, row);
      if ("rejection" in outcome) reason = outcome.rejection.reason;
      else row = outcome.row;
    }
  }
  if (row !== current) await emitCost(ctx, "core.cost.updated", row, "MODULE");
  return toCost(ctx, row, t, reason);
}

/**
 * Borra el coste de una entidad que desaparece. `expense`: qué ha sido de su gasto. Con
 * `deleteExpense: false`, o si Gastos está desactivado o no puede borrarlo (liquidado, sin
 * permiso, hogar que no lo admite), el gasto se conserva.
 */
export async function removeCost(ctx: HouseholdContext, source: EntityRef, options: { deleteExpense?: boolean } = {}): Promise<{ expense: "none" | "deleted" | "kept" }> {
  return writing(ctx, source, async (ctx) => {
    const row = await findBySource(ctx.db, source);
    if (!row) return { expense: "none" };
    // Antes de llamar a Gastos: su aviso de borrado ya no encuentra el coste.
    await ctx.db.deleteFrom("core_cost").where("id", "=", row.id).execute();
    const { provider } = costsConfig();
    let expense: "none" | "deleted" | "kept" = "none";
    const active = row.status === "LINKED" ? await activeProvider(ctx.db) : null;
    if (active && row.providerRefId !== null && active.moduleId === row.providerModule) {
      const { deleted } = await active.provider.remove(ctx, row.providerRefId, { keep: options.deleteExpense === false });
      expense = deleted ? "deleted" : "kept";
    } else if (provider) {
      // Un coste desenlazado por un rechazo, o Gastos desactivado: su gasto puede seguir vivo.
      const { released } = await (await provider.load()).release(ctx, source);
      if (released) expense = "kept";
    }
    await emitCost(ctx, "core.cost.removed", row, "MODULE");
    return { expense };
  });
}

/**
 * Sincronización inversa (RF-NUC-128): Gastos avisa de que un gasto ha cambiado o se ha borrado.
 * Se llama DENTRO de su transacción (`ctx.db`) y con `lockCostSource` del origen tomado antes de
 * bloquear el gasto. La descripción del gasto no se copia al coste, salvo en uno nacido de imputar
 * ese gasto, que no tiene otra (RF-NUC-174). Al borrar el gasto, el coste que registró un módulo
 * queda sin gasto (`DETACHED`); el de haberlo imputado se borra con él, aunque el módulo de la
 * entidad esté desactivado. Si no hay coste, o nada cambia de valor (el eco de una escritura del
 * propio módulo), no hace nada.
 *
 * Un coste que se desenlazó al cambiarlo con Gastos desactivado conserva su gasto (mismo origen). Si alguien corrige después el gasto, manda la corrección: el coste toma sus valores y
 * vuelve a estar enlazado. Si no, «Pasar a Gastos» pisaría más tarde lo corregido.
 */
export async function syncFromProvider(ctx: HouseholdContext, providerRefId: string, source: EntityRef, change: ProviderChange): Promise<void> {
  const { provider } = costsConfig();
  if (!provider) return;
  await ctx.db.transaction(async (tx) => {
    const txCtx = { ...ctx, db: tx };
    const allocated = isAllocatedCost({ source });
    const row = await findBySource(tx, source, { lock: allocated });
    if (!row || row.status === "DETACHED") return;
    if (allocated && "deleted" in change) {
      await dropCost(txCtx, row, "PROVIDER");
      await announceAllocation(txCtx, "core.cost.deallocated", row);
      return;
    }
    if (row.status === "LINKED" && (row.providerModule !== provider.moduleId || row.providerRefId !== providerRefId)) return;
    if ("deleted" in change) {
      await emitCost(txCtx, "core.cost.detached", await write(txCtx, row, { ...UNLINK, status: "DETACHED" }), "PROVIDER");
      return;
    }
    const changes: Parameters<typeof write>[2] = row.status === "LINKED" ? {} : { status: "LINKED", providerModule: provider.moduleId, providerRefId };
    if (change.amountCents !== undefined && change.amountCents !== row.amountCents) changes.amountCents = change.amountCents;
    if (change.date !== undefined && change.date !== row.date) changes.date = change.date;
    if (change.paidByMemberId !== undefined && change.paidByMemberId !== row.paidByMemberId) changes.paidByMemberId = change.paidByMemberId;
    if (allocated && change.description !== undefined && change.description !== row.description) changes.description = change.description;
    if (Object.keys(changes).length === 0) return;
    await emitCost(txCtx, "core.cost.updated", await write(txCtx, row, changes), "PROVIDER");
  });
}

// ---------------------------------------------------------------------------------------
// Lecturas de los módulos de origen: no dependen de que Gastos esté activo (RF-NUC-126)

export async function getCostFor(ctx: HouseholdContext, source: EntityRef, t: Translate): Promise<Cost | null> {
  const row = await findBySource(ctx.db, source);
  return row ? toCost(ctx, row, t) : null;
}

/** Costes imputados a una entidad, del más reciente al más antiguo. */
export async function listCostsBySubject(ctx: HouseholdContext, subject: EntityRef, range: CostRange | undefined, t: Translate): Promise<Cost[]> {
  if (range) assertRange(range);
  const rows = await bySubject(ctx.db, subject, range).selectAll().orderBy("date", "desc").orderBy("id", "desc").execute();
  return toCosts(ctx, rows, t);
}

export async function sumCostsBySubject(ctx: HouseholdContext, subject: EntityRef, range?: CostRange): Promise<{ totalCents: number; count: number }> {
  const { totalCents, count } = await summaryOf(ctx.db, subject, range);
  return { totalCents, count };
}

async function summaryOf(db: TenantDb, subject: EntityRef, range: CostRange = {}, sourceModule?: string): Promise<CostSummary> {
  assertRange(range);
  return bySubject(db, subject, range, sourceModule)
    .select((eb) => [
      eb.fn.countAll<number>().as("count"),
      sumInt(eb, "amountCents").as("totalCents"),
      eb.fn.countAll<number>().filterWhere("status", "<>", "LINKED").filterWhere("amountCents", ">", 0).as("linkableCount"),
    ])
    .executeTakeFirstOrThrow();
}

// ---------------------------------------------------------------------------------------
// Rutas

/** `contract.core.costs.list`: los costes imputados a una entidad y los totales del filtro completo. */
export async function listCosts(ctx: HouseholdContext, input: CostListInput, t: Translate): Promise<Page<Cost> & { summary: CostSummary }> {
  requirePermission(ctx, "core.household.read");
  const subject: EntityRef = { moduleId: input.subjectModule, entityType: input.subjectType, entityId: input.subjectId };
  await requireSubjects(ctx, [subject]);
  const range = { from: input.from, to: input.to };
  const summary = await summaryOf(ctx.db, subject, range, input.sourceModule);
  const rows = await keysetPage(bySubject(ctx.db, subject, range, input.sourceModule).selectAll(), {
    table: "core_cost",
    orderBy: [
      { column: "date", direction: "desc" },
      { column: "id", direction: "desc" },
    ],
    query: input,
  }).execute();
  const page = toPage(rows, input, (row) => row);
  return { items: await toCosts(ctx, page.items, t), nextCursor: page.nextCursor, summary };
}

type LinkOutcome = { kind: "linked" } | { kind: "gone" } | { kind: "failed"; reason: CostWarningReason; error: unknown };

/** Enlaza UN coste en su propia transacción: lo ya enlazado se queda aunque fallen los siguientes. */
async function linkOne(ctx: HouseholdContext, candidate: CostRow): Promise<LinkOutcome> {
  try {
    return await writing(ctx, sourceOf(candidate), async (ctx): Promise<LinkOutcome> => {
      await lockHousehold(ctx.db);
      // Se relee bloqueado: otra petición ha podido enlazarlo, cambiarlo o borrarlo. La clave del
      // origen no basta: borrar una entidad quita sus gastos imputados sin tomarla (RF-NUC-174).
      const row = await ctx.db.selectFrom("core_cost").selectAll().where("id", "=", candidate.id).forUpdate().executeTakeFirst();
      if (!row) return { kind: "gone" };
      if (row.status === "LINKED") return { kind: "linked" };
      if (row.amountCents === 0) return { kind: "failed", reason: "INVALID", error: invalid("amountCents", "Un coste de 0 € no tiene gasto") };
      const active = await activeProvider(ctx.db);
      if (!active) throw providerInactive();
      const outcome = await linkRow(ctx, active, row);
      if ("rejection" in outcome) return { kind: "failed", ...outcome.rejection };
      await emitCost(ctx, "core.cost.updated", outcome.row, "MODULE");
      return { kind: "linked" };
    });
  } catch (error) {
    if (!isDomainError(error)) throw error;
    return { kind: "failed", reason: error instanceof PolicyError ? "POLICY" : "INVALID", error };
  }
}

export const providerInactive = () => new PolicyError("COST_PROVIDER_INACTIVE", "Gastos no está activo en este hogar");
/** Gastos rechazará TODOS: lo impide el hogar o el permiso general, no un gasto concreto. */
const rejectsEverything = (ctx: HouseholdContext) => ctx.household.status !== "ACTIVE" || !ctx.can(COST_PROVIDER.createPermission);
const isRejected = (reason: string) => reason === "POLICY" || reason === "FORBIDDEN";

/** Intentos por petición en bloque: acota el trabajo cuando muchos costes fallan siempre. */
const LINK_ATTEMPTS_MAX = COST_LINK_MAX * 5;

/**
 * `contract.core.costs.link`, «Pasar a Gastos» (RF-NUC-127): crea y enlaza el gasto de unos
 * costes, o de todos los pendientes de una entidad. Idempotente: un coste ya enlazado cuenta
 * como enlazado y no se toca. Una transacción por coste, así que el avance parcial se conserva.
 *
 * Con `subject`, del más antiguo al más reciente y hasta 100 ENLAZADOS: los que fallan (quien
 * pagó ya no está) no consumen ese cupo, de modo que repetir la petición llega a los que van
 * detrás aunque los primeros fallen siempre. Como mucho se intentan 500; si ninguno de los 100
 * primeros se enlaza porque Gastos los rechaza todos (el hogar o el permiso), se para ahí.
 * `remaining` son los pendientes que no se han intentado: los que han fallado están en `failed`.
 *
 * Si no se enlaza ninguno y todos se rechazan, responde el primer rechazo (409 o 403).
 */
export async function linkCosts(ctx: HouseholdContext, input: CostLinkInput): Promise<CostLinkOutput> {
  requireWritable(ctx);
  requirePermission(ctx, "core.household.read");
  const { costIds, subject } = input;
  if ((costIds === undefined) === (subject === undefined)) throw invalid("costIds", "Indica los costes o la entidad, no las dos cosas");

  const linked: string[] = [];
  const failed: CostLinkOutput["failed"] = [];
  let firstError: unknown;
  const run = async (row: CostRow) => {
    const outcome = await linkOne(ctx, row);
    if (outcome.kind === "linked") linked.push(row.id);
    if (outcome.kind !== "failed") return;
    firstError ??= outcome.error;
    failed.push({ costId: row.id, reason: outcome.reason });
  };
  const allRejected = () => linked.length === 0 && failed.length > 0 && failed.every((item) => isRejected(item.reason));

  let remaining = 0;
  if (subject) {
    await requireSubjects(ctx, [subject]);
    if (!(await activeProvider(ctx.db))) throw providerInactive();
    const pending = () => bySubject(ctx.db, subject).where("status", "<>", "LINKED").where("amountCents", ">", 0);
    let after: CostRow | undefined;
    let attempts = 0;
    while (linked.length < COST_LINK_MAX && attempts < LINK_ATTEMPTS_MAX && !(allRejected() && rejectsEverything(ctx))) {
      const last = after;
      let query = pending().selectAll().orderBy("date", "asc").orderBy("id", "asc").limit(COST_LINK_MAX);
      if (last) query = query.where((eb) => eb.or([eb("date", ">", last.date), eb.and([eb("date", "=", last.date), eb("id", ">", last.id)])]));
      const rows = await query.execute();
      for (const row of rows) {
        if (linked.length >= COST_LINK_MAX) break;
        await run(row);
        attempts += 1;
      }
      if (rows.length < COST_LINK_MAX) break;
      after = rows.at(-1);
    }
    let rest = pending();
    if (failed.length > 0) rest = rest.where("id", "not in", failed.map((item) => item.costId));
    remaining = (await rest.select((eb) => eb.fn.countAll<number>().as("count")).executeTakeFirstOrThrow()).count;
  } else {
    const ids = [...new Set(costIds)];
    const rows = new Map((await ctx.db.selectFrom("core_cost").selectAll().where("id", "in", ids).execute()).map((row) => [row.id, row]));
    // Uno ajeno o inexistente: 404 de toda la petición, antes de escribir nada.
    if (rows.size !== ids.length) throw new NotFoundError("Coste no encontrado");
    const subjects = new Map([...rows.values()].map((row) => [entityRefKey(subjectOf(row)), subjectOf(row)]));
    await requireSubjects(ctx, [...subjects.values()]);
    if (!(await activeProvider(ctx.db))) throw providerInactive();
    for (const id of ids) await run(rows.get(id) as CostRow);
  }
  if (allRejected()) throw firstError;
  return { linked, failed, remaining };
}

/**
 * Documentos que tienen los gastos enlazados a los costes de un módulo, por su sujeto o por sus
 * registros: los que se irían con esos gastos al borrarlos. Solo el número (RF-GAS-05 CA7).
 */
export async function countExpenseDocuments(db: TenantDb, moduleId: string, of: { subject: EntityRef } | { entityType: string; sourceIds: readonly string[] }): Promise<number> {
  if (!(await activeProvider(db))) return 0;
  let query = db.selectFrom("core_cost").select("providerRefId").where("sourceModule", "=", moduleId).where("status", "=", "LINKED").where("providerRefId", "is not", null);
  if ("subject" in of) query = query.where("subjectModule", "=", of.subject.moduleId).where("subjectType", "=", of.subject.entityType).where("subjectId", "=", of.subject.entityId);
  else if (of.sourceIds.length === 0) return 0;
  else query = query.where("sourceType", "=", of.entityType).where("sourceId", "in", of.sourceIds);
  const ids = (await query.execute()).flatMap(({ providerRefId }) => (providerRefId === null ? [] : [providerRefId]));
  let total = 0;
  for (const count of (await countDocumentsOf(db, { moduleId: COST_PROVIDER.moduleId, entityType: COST_PROVIDER_ENTITY }, ids)).values()) total += count;
  return total;
}
