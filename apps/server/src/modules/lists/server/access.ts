import type { ExpressionBuilder } from "kysely";
import { NotFoundError, type EntityRef } from "@fogarr/core/kernel";
import { canAccessList, isVisibleToHousehold } from "@fogarr/module-lists/domain/visibility";
import type { TenantDatabase, TenantDb } from "@/core/db";
import { emit, type EmitOptions } from "@/core/events";
import type { HouseholdContext, VisibilityProvider } from "@/core/kernel";
import { listArchived, listNotFound } from "./errors";
import type { ListRow } from "./lists.repo";

// Punto ÚNICO que aplica visibilidad y archivado a una lista (docs/spec/03-listas.md,
// apartado 5.1, `access.ts`): todos los servicios del módulo pasan por aquí. Una lista que
// no existe, de otro hogar (el cliente acotado no la encuentra) o PRIVADA de otro miembro
// responde exactamente el mismo 404 `LIST_NOT_FOUND`, sea cual sea el rol de quien pregunta.

export const listRef = (listId: string): EntityRef => ({ moduleId: "lists", entityType: "list", entityId: listId });

/**
 * `canAccessList` (`domain/visibility.ts`) como condición SQL, para las lecturas de muchas listas.
 * Enumera lo que SÍ se ve: una visibilidad desconocida queda fuera, igual que allí.
 */
export function whereListVisible(eb: ExpressionBuilder<TenantDatabase, "lists_list">, memberId: string) {
  return eb.or([
    eb("lists_list.visibility", "=", "HOUSEHOLD"),
    eb.and([eb("lists_list.visibility", "=", "PRIVATE"), eb("lists_list.ownerMemberId", "=", memberId)]),
    eb.and([
      eb("lists_list.visibility", "=", "RESTRICTED"),
      eb.or([eb("lists_list.createdByMemberId", "=", memberId), eb(eb.val(memberId), "=", eb.fn.any("lists_list.sharedWithMemberIds"))]),
    ]),
  ]);
}

/** Subconsulta con los identificadores de las listas que ve el miembro, para filtrar sus elementos. */
export function visibleListIds(eb: ExpressionBuilder<TenantDatabase, "lists_item">, memberId: string) {
  return eb
    .selectFrom("lists_list")
    .select("lists_list.id")
    .where((inner) => whereListVisible(inner as unknown as ExpressionBuilder<TenantDatabase, "lists_list">, memberId));
}

/** Qué listas y elementos ve cada miembro, para que el núcleo filtre la actividad que los nombra. */
export const listsVisibility: VisibilityProvider = {
  list: {
    visibleIds: (eb, memberId) => eb.selectFrom("lists_list").select("lists_list.id").where((list) => whereListVisible(list as never, memberId)),
    householdIds: (eb) => eb.selectFrom("lists_list").select("lists_list.id").where("lists_list.visibility", "=", "HOUSEHOLD"),
    deletedEvent: "lists.list.deleted",
  },
  listItem: {
    visibleIds: (eb, memberId) =>
      eb
        .selectFrom("lists_item")
        .innerJoin("lists_list", "lists_list.id", "lists_item.listId")
        .select("lists_item.id")
        .where((list) => whereListVisible(list as never, memberId)),
    householdIds: (eb) =>
      eb.selectFrom("lists_item").innerJoin("lists_list", "lists_list.id", "lists_item.listId").select("lists_item.id").where("lists_list.visibility", "=", "HOUSEHOLD"),
  },
};

/** La lista, si el miembro la ve; si no, 404 `LIST_NOT_FOUND`. Vale también archivada. */
export async function loadListForRead(ctx: HouseholdContext, listId: string, db: TenantDb = ctx.db): Promise<ListRow> {
  const row = await db.selectFrom("lists_list").selectAll().where("id", "=", listId).executeTakeFirst();
  if (!row || !canAccessList(ctx.member.id, row)) throw listNotFound();
  return row;
}

/**
 * La lista para escribir en ella, BLOQUEADA hasta el final de la transacción: dos escrituras
 * simultáneas sobre la misma lista (o sus elementos) van una detrás de otra, así que el orden,
 * los recuentos y la revisión salen siempre coherentes. Archivada: 409 `LIST_ARCHIVED`, salvo
 * para las acciones que la gestionan (`allowArchived`: archivar, restaurar, borrar).
 */
export async function loadListForWrite(ctx: HouseholdContext, tx: TenantDb, listId: string, options: { allowArchived?: boolean } = {}): Promise<ListRow> {
  const row = await tx.selectFrom("lists_list").selectAll().where("id", "=", listId).forUpdate().executeTakeFirst();
  if (!row || !canAccessList(ctx.member.id, row)) throw listNotFound();
  if (row.archivedAt !== null && !options.allowArchived) throw listArchived();
  return row;
}

/**
 * Bloquea el hogar hasta confirmar: la baja de un miembro (que lo toma `FOR UPDATE`) espera a esta
 * escritura y su manejador ya la ve, o va antes y aquí el miembro ya no está `ACTIVE`. Se pide
 * DESPUÉS de bloquear la lista.
 */
export async function lockHousehold(tx: TenantDb): Promise<void> {
  await tx.selectFrom("core_household").select("id").forKeyShare().execute();
}

/** Cómo está el miembro, con el hogar bloqueado: antes de escribir lo que su baja deba deshacer. */
export async function lockedMember(tx: TenantDb, memberId: string): Promise<{ id: string; status: string; role: string } | undefined> {
  await lockHousehold(tx);
  return tx.selectFrom("core_member").select(["id", "status", "role"]).where("id", "=", memberId).executeTakeFirst();
}

/**
 * Antes de dejar activa una lista PRIVADA de quien escribe: si ha salido del hogar con la petición
 * a medias, el mismo 404 que recibiría la siguiente. Si no, quedaría activa y sin nadie que la vea.
 */
export async function assertStillMember(ctx: HouseholdContext, tx: TenantDb): Promise<void> {
  if ((await lockedMember(tx, ctx.member.id))?.status !== "ACTIVE") throw new NotFoundError("Hogar no encontrado");
}

/**
 * Emite un evento de una lista dentro de la transacción. Solo se anota en la actividad del hogar
 * si la lista la ve todo el hogar (apartado 9.1). De una privada no
 * queda ni rastro en la actividad (ni título, ni referencia), aunque el evento lo declare
 * auditado; sus suscriptores, si los hubiera, sí lo reciben.
 */
export async function emitForList(
  ctx: HouseholdContext,
  tx: TenantDb,
  list: Pick<ListRow, "id" | "visibility">,
  name: string,
  payload: unknown,
  options: Omit<EmitOptions, "ref" | "audit"> = {},
): Promise<void> {
  await emit(ctx, name, payload, { ...options, tx, ref: listRef(list.id), audit: isVisibleToHousehold(list) });
}
