import type { Page } from "@fogarr/core/contract";
import { ValidationError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { cleanText, isSingleEmoji } from "@fogarr/core/lib/text";
import {
  AISLE_KEYWORD_MAX,
  AISLE_LABEL_MAX,
  autoAssignAisle,
  effectiveAisles,
  isCustomAisle,
  isSystemAisle,
  MAX_AISLE_KEYWORDS,
  MAX_CUSTOM_AISLES,
  type EffectiveAisle,
} from "@fogarr/module-lists/domain/aisles";
import { normalizeItemName } from "@fogarr/module-lists/domain/normalize";
import { mergeOrder } from "@fogarr/module-lists/domain/ordering";
import type { Aisle, AisleUpsertInput, OrderInput } from "@fogarr/module-lists/domain/types";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { recordChanges } from "@/core/sync";
import { householdChanges } from "./changes";
import { invalidInput } from "./errors";
import type { AisleRow, ListRow } from "./lists.repo";

// Pasillos de cada hogar (docs/spec/03-listas.md, RF-LIS-27). El vocabulario de sistema vive en el
// código; `lists_aisle` solo guarda lo que el hogar cambia y los pasillos propios. Los ve todo el
// hogar. Todas las escrituras toman el mismo bloqueo: el orden y el máximo salen siempre coherentes.

const LOCK = "lists.aisles";

async function loadVocabulary(db: TenantDb): Promise<EffectiveAisle[]> {
  return effectiveAisles(await db.selectFrom("lists_aisle").selectAll().execute());
}

const toAisle = ({ keywords, ...aisle }: EffectiveAisle): Aisle => ({ ...aisle, keywords: [...keywords] });

/** Vocabulario del hogar (`aisles.list`), en su orden y con los ocultos incluidos. */
export async function listAisles(ctx: HouseholdContext): Promise<Page<Aisle>> {
  requirePermission(ctx, "lists.list.read");
  return { items: (await loadVocabulary(ctx.db)).map(toAisle), nextCursor: null };
}

function validLabel(value: string): string {
  const label = cleanText(value);
  if (label.length === 0 || Array.from(label).length > AISLE_LABEL_MAX) throw new ValidationError(`El nombre debe tener entre 1 y ${AISLE_LABEL_MAX} caracteres`, { field: "label" });
  return label;
}

function validEmoji(value: string | null): string | null {
  const emoji = value?.trim() ?? "";
  if (emoji === "") return null;
  if (!isSingleEmoji(emoji)) throw new ValidationError("Debe ser un único emoji", { field: "emoji" });
  return emoji;
}

/** Sin vacías ni repetidas (sin mirar mayúsculas ni tildes), como las escribió la persona. */
function validKeywords(values: readonly string[]): string[] {
  const keywords = new Map<string, string>();
  for (const value of values) {
    const keyword = cleanText(value);
    if (Array.from(keyword).length > AISLE_KEYWORD_MAX) throw new ValidationError(`Una palabra clave no puede pasar de ${AISLE_KEYWORD_MAX} caracteres`, { field: "keywords" });
    const normalized = normalizeItemName(keyword);
    if (normalized !== "" && !keywords.has(normalized)) keywords.set(normalized, keyword);
  }
  if (keywords.size > MAX_AISLE_KEYWORDS) throw new ValidationError(`Como mucho ${MAX_AISLE_KEYWORDS} palabras clave`, { field: "keywords" });
  return [...keywords.values()];
}

/** Pone un pasillo en un sitio; uno de sistema sin cambios estrena su fila. Devuelve el `id` de la fila. */
async function place(ctx: HouseholdContext, tx: TenantDb, aisle: EffectiveAisle, sortOrder: number): Promise<string> {
  const row = await tx
    .insertInto("lists_aisle")
    .values({ id: createId(), key: aisle.key, label: aisle.label, emoji: aisle.emoji, isHidden: aisle.isHidden, keywords: [...aisle.keywords], sortOrder, createdAt: ctx.now, updatedAt: ctx.now })
    .onConflict((conflict) => conflict.columns(["householdId", "key"]).doUpdateSet({ sortOrder, updatedAt: ctx.now }))
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Cambia un pasillo, o crea uno propio con la clave que trae el cliente: repetirlo deja lo mismo.
 * Solo cambia lo que viene. Uno nuevo va detrás de los demás y delante de «Otros», si sigue al final.
 */
export async function upsertAisle(ctx: HouseholdContext, input: AisleUpsertInput & { key: string }): Promise<Aisle> {
  requirePermission(ctx, "lists.aisle.manage");
  const isSystem = isSystemAisle(input.key);
  if (!isSystem && !isCustomAisle(input.key)) throw invalidInput("INVALID_AISLE", "Ese pasillo no existe");
  if (isSystem && input.label !== undefined) throw new ValidationError("El nombre de un pasillo de sistema no se cambia", { field: "label" });
  const label = input.label === undefined ? undefined : validLabel(input.label);
  const emoji = input.emoji === undefined ? undefined : validEmoji(input.emoji);
  const keywords = input.keywords === undefined ? undefined : validKeywords(input.keywords);
  return ctx.db.transaction(async (tx) => {
    await tx.lockKey(LOCK);
    const vocabulary = await loadVocabulary(tx);
    const current = vocabulary.find((aisle) => aisle.key === input.key);
    if (!current && label === undefined) throw new ValidationError("Un pasillo nuevo necesita nombre", { field: "label" });
    if (!current && vocabulary.filter((aisle) => !aisle.isSystem).length >= MAX_CUSTOM_AISLES) {
      throw invalidInput("AISLE_LIMIT_REACHED", "El hogar ha alcanzado el máximo de pasillos propios", { max: MAX_CUSTOM_AISLES });
    }
    // Uno nuevo va el último, o justo delante de «Otros» si es el que cierra.
    const last = vocabulary.at(-1);
    const position = current?.sortOrder ?? Math.max(...vocabulary.filter((aisle) => aisle !== last || aisle.key !== "other").map((aisle) => aisle.sortOrder)) + 1;
    const pushed = !current && last?.key === "other" && last.sortOrder <= position ? last : null;
    const values = {
      label: isSystem ? null : (label ?? current?.label ?? null),
      emoji: emoji === undefined ? (current?.emoji ?? null) : emoji,
      isHidden: input.isHidden ?? current?.isHidden ?? false,
      keywords: keywords ?? [...(current?.keywords ?? [])],
      sortOrder: position,
      updatedAt: ctx.now,
    };
    const row = await tx
      .insertInto("lists_aisle")
      .values({ id: createId(), key: input.key, ...values, createdAt: ctx.now })
      .onConflict((conflict) => conflict.columns(["householdId", "key"]).doUpdateSet(values))
      .returning("id")
      .executeTakeFirstOrThrow();
    const touched = [row.id, ...(pushed ? [await place(ctx, tx, pushed, position + 1)] : [])];
    await recordChanges(tx, ctx, householdChanges("listAisle", touched, "UPSERT"));
    const saved = (await loadVocabulary(tx)).find((aisle) => aisle.key === input.key);
    if (!saved) throw new Error("el pasillo recién guardado no está");
    return toAisle(saved);
  });
}

/**
 * Borra un pasillo propio. Sus elementos conservan el valor y se ven en «Sin pasillo», como los de uno
 * oculto. Uno de sistema no se borra (se oculta): 422. Ya borrado, `deleted: false`.
 */
export async function deleteAisle(ctx: HouseholdContext, input: { key: string }): Promise<{ deleted: boolean }> {
  requirePermission(ctx, "lists.aisle.manage");
  if (!isCustomAisle(input.key)) throw invalidInput("INVALID_AISLE", "Ese pasillo no se puede borrar");
  return ctx.db.transaction(async (tx) => {
    await tx.lockKey(LOCK);
    const row = await tx.deleteFrom("lists_aisle").where("key", "=", input.key).returning("id").executeTakeFirst();
    if (!row) return { deleted: false };
    await recordChanges(tx, ctx, householdChanges("listAisle", [row.id], "DELETE"));
    return { deleted: true };
  });
}

/** Reordena los pasillos, ocultos incluidos: misma tolerancia que las listas (RF-LIS-04 CA2). */
export async function reorderAisles(ctx: HouseholdContext, input: OrderInput): Promise<{ reordered: number }> {
  requirePermission(ctx, "lists.aisle.manage");
  return ctx.db.transaction(async (tx) => {
    await tx.lockKey(LOCK);
    const vocabulary = new Map((await loadVocabulary(tx)).map((aisle) => [aisle.key, aisle]));
    const order = mergeOrder([...vocabulary.keys()], input.order);
    const moved: string[] = [];
    for (const [index, key] of order.entries()) {
      const aisle = vocabulary.get(key);
      if (!aisle || aisle.sortOrder === index + 1) continue;
      moved.push(await place(ctx, tx, aisle, index + 1));
    }
    await recordChanges(tx, ctx, householdChanges("listAisle", moved, "UPSERT"));
    return { reordered: order.length };
  });
}

/** Cómo se decide el pasillo de lo que se escribe en una lista de la compra. */
export interface AisleRules {
  isKnown(key: string): boolean;
  /** El que eligió una persona para ese nombre (RF-LIS-20 CA3) o, si no, el de las palabras clave. */
  auto(name: string): string | null;
}

/** `names`: los que se van a escribir. Solo se usa en listas con pasillos. */
export async function aisleRules(tx: TenantDb, list: Pick<ListRow, "type">, names: readonly string[]): Promise<AisleRules> {
  const vocabulary = await loadVocabulary(tx);
  const known = new Set(vocabulary.map((aisle) => aisle.key));
  const normalized = [...new Set(names.map(normalizeItemName))];
  const learned =
    normalized.length === 0
      ? []
      : await tx.selectFrom("lists_item_history").select(["normalizedName", "aisleKey"]).where("type", "=", list.type).where("isAisleManual", "=", true).where("normalizedName", "in", normalized).execute();
  const chosen = new Map(learned.map((row) => [row.normalizedName, row.aisleKey]));
  return {
    isKnown: (key) => known.has(key),
    auto(name) {
      const manual = chosen.get(normalizeItemName(name));
      // Un pasillo elegido que el hogar ha borrado ya no vale.
      return manual !== undefined && (manual === null || known.has(manual)) ? manual : autoAssignAisle(name, vocabulary);
    },
  };
}

/** Fila para la réplica: solo lo que el hogar ha cambiado o creado. */
export const toSyncAisle = ({ id, key, label, emoji, sortOrder, isHidden, keywords }: AisleRow) => ({ id, key, label, emoji, sortOrder, isHidden, keywords });
