import type { Page } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { LIST_TYPE_CAPABILITIES } from "@fogarr/module-lists/domain/list-types";
import { normalizeItemName } from "@fogarr/module-lists/domain/normalize";
import { quantityFromDb } from "@fogarr/module-lists/domain/quantity";
import { pickSuggestions } from "@fogarr/module-lists/domain/suggestions";
import { MAX_HISTORY_PER_TYPE, type HiddenSuggestion, type Suggestion, type SuggestionListInput, type SyncItemHistory } from "@fogarr/module-lists/domain/types";
import { isVisibleToHousehold } from "@fogarr/module-lists/domain/visibility";
import { instantFromDb, type TenantDb } from "@/core/db";
import { forEachHousehold } from "@/core/jobs";
import { logger, type HouseholdContext, type JobHandler } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { recordChanges, type SyncRecord } from "@/core/sync";
import { loadListForRead } from "./access";
import { householdChanges } from "./changes";
import type { HistoryRow, ListRow } from "./lists.repo";

// Artículos frecuentes y sugerencias (docs/spec/03-listas.md, RF-LIS-20). El historial lo ve todo el
// hogar, así que SOLO se alimenta de listas que ve todo el hogar (CA4), y lo aprendido en una que deja
// de verlo entero se olvida (`forgetList`). Toda escritura toma el mismo bloqueo, siempre DESPUÉS
// del de la lista.

const LOCK = "lists.history";

/** Un artículo usado. `aisle`: el pasillo que ha elegido una persona; sin él, no eligió ninguno. */
export interface ItemUsage {
  name: string;
  quantity: string | null;
  unit: string | null;
  aisle?: { key: string | null };
}

/**
 * Recuerda lo que se acaba de guardar en una lista. Va DESPUÉS de confirmar el alta, en su propia
 * transacción, y su fallo no hace fallar nada (apartado 5.2, regla 4). `counts: false`: solo se ha
 * corregido el pasillo de algo que ya estaba.
 */
export async function recordUsage(ctx: HouseholdContext, listId: string, usages: readonly ItemUsage[], options: { counts: boolean } = { counts: true }): Promise<void> {
  if (usages.length === 0) return;
  try {
    await ctx.db.transaction((tx) => learn(ctx, tx, listId, usages, options.counts));
  } catch (error) {
    logger.error({ householdId: ctx.householdId, err: error }, "no se han podido recordar los artículos usados");
  }
}

async function learn(ctx: HouseholdContext, tx: TenantDb, listId: string, usages: readonly ItemUsage[], counts: boolean): Promise<void> {
  // Bloqueada y vuelta a mirar: pudo pasar a privada después del alta, y entonces no se aprende.
  const list = await tx.selectFrom("lists_list").select(["id", "type", "visibility"]).where("id", "=", listId).forShare().executeTakeFirst();
  if (!list || !isVisibleToHousehold(list) || !LIST_TYPE_CAPABILITIES[list.type].suggestions) return;
  await tx.lockKey(LOCK);
  const names = [...new Set(usages.map((usage) => normalizeItemName(usage.name)))];
  const rows = new Map((await tx.selectFrom("lists_item_history").selectAll().where("type", "=", list.type).where("normalizedName", "in", names).execute()).map((row) => [row.normalizedName, row]));
  const touched = new Set<string>();
  for (const { name, quantity, unit, aisle } of usages) {
    const normalizedName = normalizeItemName(name);
    const row = rows.get(normalizedName);
    const values = {
      displayName: name,
      unit: unit ?? row?.unit ?? null,
      lastQuantity: quantity ?? row?.lastQuantity ?? null,
      aisleKey: aisle ? aisle.key : (row?.aisleKey ?? null),
      isAisleManual: aisle !== undefined || (row?.isAisleManual ?? false),
      sourceListIds: [...new Set([...(row?.sourceListIds ?? []), list.id])],
      updatedAt: ctx.now,
    };
    const saved = row
      ? await tx
          .updateTable("lists_item_history")
          .set({ ...values, ...(counts ? { useCount: row.useCount + 1, lastUsedAt: ctx.now } : {}) })
          .where("id", "=", row.id)
          .returningAll()
          .executeTakeFirstOrThrow()
      : await tx
          .insertInto("lists_item_history")
          .values({ id: createId(), type: list.type, normalizedName, ...values, useCount: 1, lastUsedAt: ctx.now, createdAt: ctx.now })
          .returningAll()
          .executeTakeFirstOrThrow();
    rows.set(normalizedName, saved);
    touched.add(saved.id);
  }
  await recordChanges(tx, ctx, householdChanges("itemHistory", [...touched], "UPSERT"));
}

/**
 * La lista (ya BLOQUEADA por quien llama) deja de verla todo el hogar: se olvida lo que solo se
 * aprendió en ella, también lo que ya se vació. Lo usado además en otra lista del hogar se queda, sin la
 * última cantidad ni la unidad, que pudieron escribirse en esta.
 * Devuelve lo que quien llama debe anotar en su `recordChanges`.
 */
export async function forgetList(tx: TenantDb, list: Pick<ListRow, "id" | "type">): Promise<SyncRecord[]> {
  await tx.lockKey(LOCK);
  const rows = (await tx.selectFrom("lists_item_history").select(["id", "sourceListIds"]).where("type", "=", list.type).execute()).filter((row) => row.sourceListIds.includes(list.id));
  const only = rows.filter((row) => row.sourceListIds.length === 1).map((row) => row.id);
  if (only.length > 0) await tx.deleteFrom("lists_item_history").where("id", "in", only).execute();
  const shared = rows.filter((row) => row.sourceListIds.length > 1);
  for (const row of shared) {
    await tx.updateTable("lists_item_history").set({ sourceListIds: row.sourceListIds.filter((id) => id !== list.id), lastQuantity: null, unit: null }).where("id", "=", row.id).execute();
  }
  return [...householdChanges("itemHistory", only, "DELETE"), ...householdChanges("itemHistory", shared.map((row) => row.id), "UPSERT")];
}

/**
 * Sugerencias (CA1) o «Frecuentes» (CA2, sin texto). Con `excludeListId` no salen los pendientes de esa
 * lista, que el miembro tiene que ver (404 si no), y el tipo es el suyo.
 */
export async function suggestItems(ctx: HouseholdContext, input: SuggestionListInput): Promise<Page<Suggestion>> {
  requirePermission(ctx, "lists.list.read");
  const list = input.excludeListId === undefined ? null : await loadListForRead(ctx, input.excludeListId);
  const type = input.type ?? list?.type ?? "SHOPPING";
  if (!LIST_TYPE_CAPABILITIES[type].suggestions) return { items: [], nextCursor: null };
  const [history, pending] = await Promise.all([
    ctx.db.selectFrom("lists_item_history").selectAll().where("type", "=", type).where("isHidden", "=", false).execute(),
    list ? ctx.db.selectFrom("lists_item").select("name").where("listId", "=", list.id).where("isChecked", "=", false).execute() : [],
  ]);
  return { items: pickSuggestions(history.map(toItemHistory), { query: input.q, pendingNames: pending.map((row) => row.name), limit: input.limit }), nextCursor: null };
}

/** Lo oculta o lo vuelve a sugerir a todo el hogar. `false`: ya estaba así, o ya no está. */
async function setHidden(ctx: HouseholdContext, historyId: string, isHidden: boolean): Promise<boolean> {
  requirePermission(ctx, "lists.item.update");
  return ctx.db.transaction(async (tx) => {
    await tx.lockKey(LOCK);
    const row = await tx.updateTable("lists_item_history").set({ isHidden, updatedAt: ctx.now }).where("id", "=", historyId).where("isHidden", "=", !isHidden).returning("id").executeTakeFirst();
    if (row) await recordChanges(tx, ctx, householdChanges("itemHistory", [row.id], "UPSERT"));
    return row !== undefined;
  });
}

/** «No sugerir más» (CA5), para todo el hogar. */
export const hideSuggestion = async (ctx: HouseholdContext, input: { historyId: string }): Promise<{ hidden: boolean }> => ({ hidden: await setHidden(ctx, input.historyId, true) });

/** Lo que el hogar ha dejado de sugerir (CA5), por nombre. */
export async function listHiddenSuggestions(ctx: HouseholdContext): Promise<Page<HiddenSuggestion>> {
  requirePermission(ctx, "lists.item.update");
  const rows = await ctx.db.selectFrom("lists_item_history").select(["id", "displayName", "type"]).where("isHidden", "=", true).orderBy("normalizedName").orderBy("type").orderBy("id").execute();
  return { items: rows.map((row) => ({ id: row.id, name: row.displayName, type: row.type })), nextCursor: null };
}

/** Vuelve a sugerirlo a todo el hogar (CA5). Repetirlo, o uno que ya no está, no cambia nada. */
export const restoreSuggestion = async (ctx: HouseholdContext, input: { historyId: string }): Promise<{ restored: boolean }> => ({ restored: await setHidden(ctx, input.historyId, false) });

export function toItemHistory(row: HistoryRow): SyncItemHistory {
  return {
    id: row.id,
    type: row.type,
    normalizedName: row.normalizedName,
    displayName: row.displayName,
    aisleKey: row.aisleKey,
    isAisleManual: row.isAisleManual,
    unit: row.unit,
    lastQuantity: quantityFromDb(row.lastQuantity),
    useCount: row.useCount,
    lastUsedAt: instantFromDb(row.lastUsedAt),
    isHidden: row.isHidden,
  };
}

/** Trabajo `lists.history.prune` (apartado 9.3): deja los 1000 más recientes de cada tipo, y antes que nada los de «No sugerir más». */
export const pruneHistory: JobHandler = async (_payload, run) => {
  await forEachHousehold("lists", { now: run.now, signal: run.signal }, async (scope) => {
    await scope.db.transaction(async (tx) => {
      await tx.lockKey(LOCK);
      const removed: string[] = [];
      for (const type of ["SHOPPING", "PACKING"] as const) {
        const excess = await tx.selectFrom("lists_item_history").select("id").where("type", "=", type).orderBy("isHidden", "desc").orderBy("lastUsedAt", "desc").orderBy("id").offset(MAX_HISTORY_PER_TYPE).execute();
        removed.push(...excess.map((row) => row.id));
      }
      if (removed.length === 0) return;
      await tx.deleteFrom("lists_item_history").where("id", "in", removed).execute();
      await recordChanges(tx, scope, householdChanges("itemHistory", removed, "DELETE"));
    });
  });
};
