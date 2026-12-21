import type { Selectable } from "kysely";
import {
  LIST_PROPOSAL_NOTE_MAX,
  LIST_PROPOSAL_QUANTITY_MAX,
  LIST_PROPOSAL_TEXT_MAX,
  type ListProposal,
  type ListProposalAcceptInput,
  type ListProposalAcceptOutput,
  type ListProposalDecidedData,
  type ListProposalListInput,
  type ListProposalListOutput,
} from "@fogarr/core/contract";
import { isModuleId, NotFoundError, PolicyError, ValidationError, type EntityRef, type ModuleId } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { cleanText } from "@fogarr/core/lib/text";
import { instantFromDb, keysetPage, toPage, type DB, type TenantDb } from "@/core/db";
import { emit, emitFrom, type EventSource } from "@/core/events";
import type { HouseholdContext, ListTargetProvider, SyncEntity } from "@/core/kernel";
import { requirePermission, requireWritable } from "@/core/permissions";
import { isSyncEntity, recordChanges, type SyncOp } from "@/core/sync";
import { LIST_PROPOSAL_SYNC_TYPE, listProposalsConfig, proposalLockKey } from "./config";

// Propuestas a listas (02-arquitectura-modular.md, apartado 6.15; RF-NUC-170 y RF-NUC-171;
// docs/spec/03-listas.md, RF-LIS-36). Un módulo propone («Pienso de Lúa») y una persona confirma:
// nada entra solo en una lista. El núcleo guarda la propuesta; el módulo con
// `providers.listTarget` (Listas) da los destinos y añade el elemento al confirmarla.
//
// PERMISOS. `propose`, `proposeFrom` y `withdraw` los llama el módulo de origen, que ya ha
// comprobado el permiso sobre su entidad. Las rutas usan los permisos del proveedor: leerlo para
// ver (sin él, la lista sale vacía, sin 403) y su `decidePermission` para confirmar y descartar.
//
// RÉPLICA (RF-NUC-161). La propuesta es una entidad `listProposal` del ámbito del proveedor, si su
// proveedor de sincronización la declara. Solo se replican las pendientes: al decidirla se anota
// como UPSERT (la fila sigue existiendo) y, como la carga ya no la devuelve, el núcleo la entrega
// como retirada. Borrarla (`withdraw`) se anota como DELETE.
//
// BLOQUEOS. Proponer toma la clave de su `dedupeKey`; decidir, la fila con `FOR UPDATE`; y, al
// aceptar, el proveedor toma después los suyos (lista, hogar). `recordChanges`, que bloquea el
// hogar, va siempre al final: nadie espera otro bloqueo teniendo ya el del hogar.

type ProposalRow = Selectable<DB["core_list_proposal"]>;

export interface ProposeInput {
  /** La entidad del módulo que origina la propuesta (el suministro que se acaba). */
  source: EntityRef;
  /** De 1 a 120 caracteres, como el nombre de un elemento de Listas. */
  text: string;
  quantity?: string | null | undefined;
  note?: string | null | undefined;
  /** La fija el módulo: con la misma clave pendiente no se crea otra. De 1 a 200. */
  dedupeKey: string;
}

export type ProposeResult = { available: false } | { available: true; proposalId: string; accepted?: { itemRef: EntityRef; href: string } };

/** De dónde propone un trabajo de hogar o la entrega de un evento: sin miembro. */
export interface ProposalOrigin {
  householdId: string;
  db: TenantDb;
  now: Date;
}

// ---------------------------------------------------------------------------------------
// Validación

const DEDUPE_KEY_MAX = 200;
const ENTITY_FIELD_MAX = 64;

const invalid = (field: string, message: string) => new ValidationError(message, { field });
/** Longitud en puntos de código, como `char_length` de PostgreSQL. */
const lengthOf = (value: string) => [...value].length;

function cleanName(value: unknown): string {
  const text = typeof value === "string" ? cleanText(value) : "";
  if (lengthOf(text) < 1 || lengthOf(text) > LIST_PROPOSAL_TEXT_MAX) throw invalid("text", "Texto no válido");
  return text;
}

/** Recorta; vacío es `null`. */
function cleanOptional(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid(field, "Valor no válido");
  const text = value.trim();
  if (text === "") return null;
  if (lengthOf(text) > max) throw invalid(field, "Valor no válido");
  return text;
}

function cleanSource(source: EntityRef): EntityRef {
  const { moduleId, entityType, entityId } = source ?? ({} as EntityRef);
  const fine = (value: unknown) => typeof value === "string" && value.length >= 1 && value.length <= ENTITY_FIELD_MAX;
  if (typeof moduleId !== "string" || !isModuleId(moduleId) || !fine(entityType) || !fine(entityId)) throw invalid("source", "Entidad de origen no válida");
  return { moduleId, entityType, entityId };
}

function cleanInput(input: ProposeInput): Omit<ProposeInput, "quantity" | "note"> & { quantity: string | null; note: string | null } {
  const { dedupeKey } = input;
  if (typeof dedupeKey !== "string" || lengthOf(dedupeKey) < 1 || lengthOf(dedupeKey) > DEDUPE_KEY_MAX) throw invalid("dedupeKey", "Clave no válida");
  return {
    source: cleanSource(input.source),
    text: cleanName(input.text),
    quantity: cleanOptional(input.quantity, "quantity", LIST_PROPOSAL_QUANTITY_MAX),
    note: cleanOptional(input.note, "note", LIST_PROPOSAL_NOTE_MAX),
    dedupeKey,
  };
}

// ---------------------------------------------------------------------------------------
// Proveedor y réplica

interface ActiveTarget {
  moduleId: ModuleId;
  provider: ListTargetProvider;
}

/**
 * El proveedor, si está activo en el hogar AHORA (leído con `db`, también dentro de la
 * transacción): configurado, no retirado de la instancia y activado en el hogar.
 */
async function activeTarget(db: TenantDb): Promise<ActiveTarget | null> {
  const { provider, disabledModules } = listProposalsConfig();
  if (!provider || disabledModules.includes(provider.moduleId)) return null;
  const row = await db.selectFrom("core_household_module").select("enabled").where("moduleId", "=", provider.moduleId).executeTakeFirst();
  return row?.enabled ? { moduleId: provider.moduleId, provider: await provider.load() } : null;
}

/** ¿Ve el miembro las propuestas? Sin acceso al módulo o sin su permiso de lectura, no. */
const canSee = (ctx: HouseholdContext, target: ActiveTarget) => ctx.canAccessModule(target.moduleId) && ctx.can(target.provider.readPermission);

/** Anota en la réplica, si el proveedor de sincronización del ámbito replica las propuestas. Va al final. */
async function recordProposals(tx: TenantDb, source: { now: Date }, ids: readonly string[], op: SyncOp): Promise<void> {
  const target = listProposalsConfig().provider;
  if (!target || ids.length === 0 || !(await isSyncEntity(target.moduleId, LIST_PROPOSAL_SYNC_TYPE))) return;
  await recordChanges(
    tx,
    source,
    ids.map((entityId) => ({ ref: { moduleId: target.moduleId, entityType: LIST_PROPOSAL_SYNC_TYPE, entityId }, op })),
  );
}

// ---------------------------------------------------------------------------------------
// Filas

const sourceOf = (row: ProposalRow): EntityRef => ({ moduleId: row.sourceModule, entityType: row.sourceType, entityId: row.sourceId }) as EntityRef;
const itemOf = (row: ProposalRow): EntityRef | null =>
  row.itemModule !== null && row.itemType !== null && row.itemId !== null ? ({ moduleId: row.itemModule, entityType: row.itemType, entityId: row.itemId } as EntityRef) : null;

/** `source`, solo para quien accede a su módulo. */
const visibleSource = (ctx: HouseholdContext, row: ProposalRow) => (isModuleId(row.sourceModule) && ctx.canAccessModule(row.sourceModule) ? sourceOf(row) : null);

function toProposal(ctx: HouseholdContext, row: ProposalRow, visibleItems: ReadonlySet<string>): ListProposal {
  const item = itemOf(row);
  return {
    id: row.id,
    source: visibleSource(ctx, row),
    text: row.text,
    quantity: row.quantity,
    note: row.note,
    status: row.status,
    item: item && visibleItems.has(item.entityId) ? item : null,
    createdByMemberId: row.createdByMemberId,
    decidedByMemberId: row.decidedByMemberId,
    decidedAt: instantFromDb(row.decidedAt),
    createdAt: instantFromDb(row.createdAt),
  };
}

/** Filas a `ListProposal`, con UNA llamada al proveedor para saber qué elementos ve el miembro. */
async function toProposals(ctx: HouseholdContext, target: ActiveTarget, rows: readonly ProposalRow[]): Promise<ListProposal[]> {
  const itemIds = [...new Set(rows.flatMap((row) => (row.status === "ACCEPTED" && row.itemId !== null && row.itemModule === target.moduleId ? [row.itemId] : [])))];
  const visible = itemIds.length > 0 ? await target.provider.visibleItems(ctx, itemIds) : new Set<string>();
  return rows.map((row) => toProposal(ctx, row, visible));
}

const decided = (ctx: HouseholdContext, row: ProposalRow) =>
  new PolicyError("PROPOSAL_ALREADY_DECIDED", "Esta propuesta ya se ha decidido", {
    status: row.status,
    decidedByYou: row.decidedByMemberId !== null && row.decidedByMemberId === ctx.member.id,
  } satisfies ListProposalDecidedData);

/**
 * Añade el elemento con los permisos de quien confirma y marca la propuesta como aceptada, en la
 * transacción de `ctx.db`. Si el proveedor falla (sin permiso, lista que no es destino, llena),
 * el error se propaga y la transacción se deshace entera: la propuesta sigue pendiente.
 */
async function acceptRow(
  ctx: HouseholdContext,
  target: ActiveTarget,
  row: ProposalRow,
  input: { listId?: string | undefined; text?: string | undefined; quantity?: string | null | undefined },
): Promise<{ row: ProposalRow; itemRef: EntityRef; href: string }> {
  const text = input.text === undefined ? row.text : cleanName(input.text);
  const quantity = input.quantity === undefined ? row.quantity : cleanOptional(input.quantity, "quantity", LIST_PROPOSAL_QUANTITY_MAX);
  const { itemRef, href } = await target.provider.addItem(ctx, { listId: input.listId, text, quantity, note: row.note });
  const decision = {
    status: "ACCEPTED" as const,
    itemModule: itemRef.moduleId,
    itemType: itemRef.entityType,
    itemId: itemRef.entityId,
    decidedByMemberId: ctx.member.id,
    decidedAt: ctx.now,
  };
  await ctx.db.updateTable("core_list_proposal").set(decision).where("id", "=", row.id).execute();
  return { row: { ...row, ...decision }, itemRef, href };
}

/** Lo que exige decidir: proveedor activo (si no, 404), hogar que admite cambios (409) y su permiso (403). */
async function requireDecide(ctx: HouseholdContext): Promise<ActiveTarget> {
  const target = await activeTarget(ctx.db);
  if (!target) throw new NotFoundError("Propuesta no encontrada");
  requireWritable(ctx);
  requirePermission(ctx, target.provider.decidePermission);
  return target;
}

const proposalPayload = (row: ProposalRow, itemRef?: EntityRef) => ({ proposalId: row.id, source: sourceOf(row), ...(itemRef ? { itemRef } : {}) });

// ---------------------------------------------------------------------------------------
// Escrituras de los módulos de origen

/**
 * Bloquea las listas de destino de VARIAS propuestas que se van a aceptar en la misma transacción
 * (`undefined`: la predeterminada). Se llama antes del primer `propose`: sin ella, la segunda lista
 * se pediría con el hogar ya tomado y se interbloquearía con quien escribe en ella. `false`: sin
 * Listas activo. Los errores son los de aceptar (403 y 404 `LIST_NOT_FOUND`).
 */
export async function lockListTargets(ctx: HouseholdContext, listIds: ReadonlyArray<string | undefined>, options: { tx: TenantDb }): Promise<boolean> {
  const target = await activeTarget(options.tx);
  if (!target) return false;
  requireWritable(ctx);
  requirePermission(ctx, target.provider.decidePermission);
  await target.provider.lockTargets({ ...ctx, db: options.tx }, listIds);
  return true;
}

interface Proposer {
  householdId: string;
  now: Date;
  /** `null`: el sistema. */
  memberId: string | null;
  /** Solo con una persona: para aceptar con sus permisos y emitir en su nombre. */
  ctx: HouseholdContext | null;
  events: (tx: TenantDb) => EventSource;
}

/**
 * `accept` de `propose`. `proposalId`: la propuesta PENDIENTE que la persona tenía delante (la
 * franja de la ficha de origen). Con él se acepta exactamente esa: si mientras tanto otro la
 * confirmó o la descartó, 409 `PROPOSAL_ALREADY_DECIDED` (con `decidedByYou`) y no se añade nada.
 * Sin él, se acepta la pendiente de la misma clave o, si no hay, se crea y se acepta una nueva:
 * es otra intención. El reintento de una petición perdida lo cubre la `Idempotency-Key` de la ruta
 * del módulo, que por eso debe ser `offline: true`.
 */
export interface ProposeAccept {
  listId?: string | undefined;
  proposalId?: string | undefined;
}

async function proposeIn(db: TenantDb, proposer: Proposer, input: ProposeInput, accept: ProposeAccept | undefined): Promise<ProposeResult> {
  const clean = cleanInput(input);
  return db.transaction(async (tx) => {
    const target = await activeTarget(tx);
    if (!target) return { available: false };
    const txCtx = proposer.ctx ? { ...proposer.ctx, db: tx } : null;
    if (accept && txCtx) {
      // Antes de escribir nada: sin permiso, `ForbiddenError` y no queda nada.
      requireWritable(txCtx);
      requirePermission(txCtx, target.provider.decidePermission);
    }
    // Dos propuestas con la misma clave a la vez: la segunda espera aquí y encuentra la primera.
    await tx.lockKey(proposalLockKey(clean.source.moduleId, clean.dedupeKey));
    let existing: ProposalRow | undefined;
    if (accept?.proposalId !== undefined && txCtx) {
      // La que la persona estaba viendo, bloqueada; decidida ya por otro, 409 (no se crea otra).
      const seen = await lockPending(txCtx, accept.proposalId);
      if (seen.sourceModule !== clean.source.moduleId || seen.dedupeKey !== clean.dedupeKey) throw invalid("proposalId", "La propuesta no es de esta entidad");
      existing = seen;
    } else {
      let pending = tx
        .selectFrom("core_list_proposal")
        .selectAll()
        .where("sourceModule", "=", clean.source.moduleId)
        .where("dedupeKey", "=", clean.dedupeKey)
        .where("status", "=", "PENDING");
      // Para aceptarla, bloqueada: quien la confirme a la vez por la ruta espera, y viceversa.
      if (accept) pending = pending.forUpdate();
      existing = await pending.executeTakeFirst();
    }
    if (existing && !accept) return { available: true, proposalId: existing.id };

    const row: ProposalRow =
      existing ??
      (await tx
        .insertInto("core_list_proposal")
        .values({
          id: createId(),
          sourceModule: clean.source.moduleId,
          sourceType: clean.source.entityType,
          sourceId: clean.source.entityId,
          text: clean.text,
          quantity: clean.quantity,
          note: clean.note,
          dedupeKey: clean.dedupeKey,
          status: "PENDING",
          createdByMemberId: proposer.memberId,
          createdAt: proposer.now,
        })
        .returningAll()
        .executeTakeFirstOrThrow());

    const accepted = accept && txCtx ? await acceptRow(txCtx, target, row, { listId: accept.listId }) : null;
    await recordProposals(tx, proposer, [row.id], "UPSERT");
    const events = proposer.events(tx);
    if (!existing) await emitFrom(events, "core.listProposal.created", proposalPayload(row));
    if (accepted) await emitFrom(events, "core.listProposal.accepted", proposalPayload(accepted.row, accepted.itemRef));
    return { available: true, proposalId: row.id, ...(accepted ? { accepted: { itemRef: accepted.itemRef, href: accepted.href } } : {}) };
  });
}

/**
 * Propone un elemento (RF-NUC-170), en la transacción de la escritura del módulo (`opts.tx`, o la
 * que abra `ctx.db` si ya es una). Sin el proveedor activo en el hogar no escribe nada y devuelve
 * `{ available: false }`. Con una pendiente de la misma `dedupeKey`, devuelve esa.
 *
 * Con `accept` («Añadir a la lista» de una persona), además la acepta en la MISMA transacción con
 * los permisos de Listas de quien llama: o se añade el elemento o no queda nada (sin permiso,
 * `ForbiddenError`; una lista que no es destino, 404 `LIST_NOT_FOUND`). Pasa `accept.proposalId`
 * si la persona tenía delante una pendiente (`ProposeAccept`).
 *
 * La `dedupeKey` es del módulo de origen: la misma clave de otro módulo es otra propuesta.
 * ORDEN DE BLOQUEOS: llámalo (y `withdraw`) ANTES del `recordChanges` del propio módulo, que
 * bloquea el hogar; si no, puede interbloquearse con un alta de Listas.
 */
export function propose(ctx: HouseholdContext, input: ProposeInput, opts: { tx?: TenantDb; accept?: ProposeAccept } = {}): Promise<ProposeResult> {
  return proposeIn(
    opts.tx ?? ctx.db,
    {
      householdId: ctx.householdId,
      now: ctx.now,
      memberId: ctx.member.id,
      ctx,
      events: (tx) => ({ householdId: ctx.householdId, db: tx, actor: { kind: ctx.actor.kind, memberId: ctx.member.id }, now: ctx.now }),
    },
    input,
    opts.accept,
  );
}

/** Propone desde un trabajo de hogar o la entrega de un evento: sin autor (`createdByMemberId` nulo) y sin `accept`. */
export function proposeFrom(origin: ProposalOrigin, input: ProposeInput, opts: { tx?: TenantDb } = {}): Promise<ProposeResult> {
  return proposeIn(
    opts.tx ?? origin.db,
    {
      householdId: origin.householdId,
      now: origin.now,
      memberId: null,
      ctx: null,
      events: (tx) => ({ householdId: origin.householdId, db: tx, actor: { kind: "system", memberId: null }, now: origin.now }),
    },
    input,
    undefined,
  );
}

/**
 * Retira (borra) las propuestas PENDIENTES de una entidad que se borra o deja de necesitarlo
 * (RF-NUC-170 f). Las decididas se conservan. Sin evento. Como `propose`, ANTES del
 * `recordChanges` del propio módulo (orden de bloqueos). Funciona aunque el proveedor esté
 * desactivado: lo que se retira no debe volver al reactivarlo.
 */
export async function withdraw(origin: ProposalOrigin, source: EntityRef, opts: { tx?: TenantDb } = {}): Promise<void> {
  const ref = cleanSource(source);
  await (opts.tx ?? origin.db).transaction(async (tx) => {
    const removed = await tx
      .deleteFrom("core_list_proposal")
      .where("sourceModule", "=", ref.moduleId)
      .where("sourceType", "=", ref.entityType)
      .where("sourceId", "=", ref.entityId)
      .where("status", "=", "PENDING")
      .returning("id")
      .execute();
    await recordProposals(
      tx,
      origin,
      removed.map((row) => row.id),
      "DELETE",
    );
  });
}

// ---------------------------------------------------------------------------------------
// Rutas

const EMPTY: ListProposalListOutput = { items: [], nextCursor: null, targets: [], canDecide: false };

/**
 * `contract.core.listProposals.list` (RF-NUC-171 a): por defecto, las pendientes, de la más
 * reciente a la más antigua; con `sourceModule`, `sourceType` y `sourceId`, solo las de esa
 * entidad. Sin el proveedor activo, o sin poder leerlo, todo vacío (RF-NUC-170 g).
 */
export async function listProposals(ctx: HouseholdContext, input: ListProposalListInput): Promise<ListProposalListOutput> {
  requirePermission(ctx, "core.household.read");
  const { sourceModule, sourceType, sourceId } = input;
  const bySource = [sourceModule, sourceType, sourceId].filter((value) => value !== undefined).length;
  if (bySource !== 0 && bySource !== 3) throw invalid("sourceModule", "Indica la entidad de origen completa: módulo, tipo e identificador");
  const target = await activeTarget(ctx.db);
  if (!target || !canSee(ctx, target)) return EMPTY;
  // Quien no accede al módulo de origen no puede preguntar por sus entidades (su `source` le llega nulo).
  if (sourceModule !== undefined && !ctx.canAccessModule(sourceModule)) return EMPTY;

  let query = ctx.db
    .selectFrom("core_list_proposal")
    .selectAll()
    .where("status", "=", input.status ?? "PENDING");
  if (sourceModule !== undefined && sourceType !== undefined && sourceId !== undefined) {
    query = query.where("sourceModule", "=", sourceModule).where("sourceType", "=", sourceType).where("sourceId", "=", sourceId);
  }
  const rows = await keysetPage(query, {
    table: "core_list_proposal",
    orderBy: [
      { column: "createdAt", direction: "desc" },
      { column: "id", direction: "desc" },
    ],
    query: input,
  }).execute();
  const page = toPage(rows, input, (row) => row);
  const canDecide = ctx.household.status !== "ARCHIVED" && ctx.can(target.provider.decidePermission);
  return {
    items: await toProposals(ctx, target, page.items),
    nextCursor: page.nextCursor,
    targets: canDecide ? await target.provider.listTargets(ctx) : [],
    canDecide,
  };
}

/** La propuesta bloqueada hasta el final de la transacción; 404 si no existe o es de otro hogar, 409 si ya se decidió. */
async function lockPending(ctx: HouseholdContext, proposalId: string): Promise<ProposalRow> {
  const row = await ctx.db.selectFrom("core_list_proposal").selectAll().where("id", "=", proposalId).forUpdate().executeTakeFirst();
  if (!row) throw new NotFoundError("Propuesta no encontrada");
  if (row.status !== "PENDING") throw decided(ctx, row);
  return row;
}

/**
 * `contract.core.listProposals.accept` (RF-NUC-171 b, c): añade UN elemento con los permisos de
 * quien confirma y marca la propuesta, en una transacción. Dos confirmaciones a la vez: la segunda
 * espera la fila y recibe 409 `PROPOSAL_ALREADY_DECIDED`; un reintento de quien la aceptó, el
 * mismo 409 con `decidedByYou: true`. Cualquier error del proveedor deja la propuesta pendiente.
 */
export async function acceptProposal(ctx: HouseholdContext, proposalId: string, input: ListProposalAcceptInput): Promise<ListProposalAcceptOutput> {
  return ctx.db.transaction(async (tx) => {
    const txCtx: HouseholdContext = { ...ctx, db: tx };
    const target = await requireDecide(txCtx);
    const row = await lockPending(txCtx, proposalId);
    const accepted = await acceptRow(txCtx, target, row, input);
    await recordProposals(tx, ctx, [row.id], "UPSERT");
    await emit(txCtx, "core.listProposal.accepted", proposalPayload(accepted.row, accepted.itemRef), { tx });
    const [proposal] = await toProposals(txCtx, target, [accepted.row]);
    return { proposal: proposal as ListProposal, href: accepted.href };
  });
}

/** `contract.core.listProposals.dismiss` (RF-NUC-171 e): la descarta sin tocar ninguna lista. */
export async function dismissProposal(ctx: HouseholdContext, proposalId: string): Promise<ListProposal> {
  return ctx.db.transaction(async (tx) => {
    const txCtx: HouseholdContext = { ...ctx, db: tx };
    await requireDecide(txCtx);
    const row = await lockPending(txCtx, proposalId);
    const decision = { status: "DISMISSED" as const, decidedByMemberId: ctx.member.id, decidedAt: ctx.now };
    await tx.updateTable("core_list_proposal").set(decision).where("id", "=", row.id).execute();
    const dismissed: ProposalRow = { ...row, ...decision };
    await recordProposals(tx, ctx, [row.id], "UPSERT");
    await emit(txCtx, "core.listProposal.dismissed", proposalPayload(dismissed), { tx });
    return toProposal(txCtx, dismissed, new Set());
  });
}

// ---------------------------------------------------------------------------------------
// Réplica: la usa el proveedor de sincronización del módulo que declara `listProposal`

const syncEntity = (ctx: HouseholdContext, row: ProposalRow): SyncEntity => ({ entityType: LIST_PROPOSAL_SYNC_TYPE, id: row.id, data: toProposal(ctx, row, new Set()) });

/**
 * Propuestas PENDIENTES como entidades de sincronización, con la forma de `listProposalSchema`
 * (`source` según el acceso del miembro). Una decidida o borrada no sale: el núcleo la retira.
 * El permiso de lectura del ámbito ya lo exige `pullChanges`.
 */
export async function loadProposalsForSync(ctx: HouseholdContext, ids: readonly string[]): Promise<SyncEntity[]> {
  if (ids.length === 0) return [];
  const rows = await ctx.db.selectFrom("core_list_proposal").selectAll().where("id", "in", [...ids]).where("status", "=", "PENDING").execute();
  return rows.map((row) => syncEntity(ctx, row));
}

/** Página de pendientes por `id` ascendente, desde `afterId` (excluido). */
export async function proposalsSnapshotPage(ctx: HouseholdContext, afterId: string | null, limit: number): Promise<SyncEntity[]> {
  if (limit < 1) return [];
  let query = ctx.db.selectFrom("core_list_proposal").selectAll().where("status", "=", "PENDING");
  if (afterId !== null) query = query.where("id", ">", afterId);
  const rows = await query.orderBy("id", "asc").limit(limit).execute();
  return rows.map((row) => syncEntity(ctx, row));
}
