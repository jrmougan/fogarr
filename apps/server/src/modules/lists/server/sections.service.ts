import { ValidationError } from "@fogarr/core/kernel";
import { createId, isClientId } from "@fogarr/core/lib/ids";
import { cleanText } from "@fogarr/core/lib/text";
import { LIST_TYPE_CAPABILITIES } from "@fogarr/module-lists/domain/list-types";
import { mergeOrder } from "@fogarr/module-lists/domain/ordering";
import { MAX_SECTIONS_PER_LIST, SECTION_NAME_MAX, type OrderInput, type SectionCreateInput, type SectionResult } from "@fogarr/module-lists/domain/types";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { recordChanges } from "@/core/sync";
import { loadListForWrite } from "./access";
import { itemChanges, listChange, sectionChanges } from "./changes";
import { idConflict, invalidInput, isUniqueViolation, sectionNotFound } from "./errors";
import { bumpRevision, findSections, toSection } from "./lists.repo";

// Secciones de una lista (docs/spec/03-listas.md, RF-LIS-24). Las ve quien ve la lista: toda escritura
// pasa por `loadListForWrite` y sube su revisión. No anotan actividad.

function validName(value: string): string {
  const name = cleanText(value);
  if (name.length === 0 || Array.from(name).length > SECTION_NAME_MAX) throw new ValidationError(`El nombre debe tener entre 1 y ${SECTION_NAME_MAX} caracteres`, { field: "name" });
  return name;
}

/** Añade una sección al final. Con el `id` del cliente, repetir la misma alta devuelve la que ya está. */
export async function createSection(ctx: HouseholdContext, input: SectionCreateInput & { listId: string }): Promise<SectionResult> {
  requirePermission(ctx, "lists.list.update");
  if (input.id !== undefined && !isClientId(input.id)) throw invalidInput("INVALID_ID", "El identificador de cliente no es un cuid2", { field: "id" });
  const name = validName(input.name);
  const id = input.id ?? createId();
  try {
    return await ctx.db.transaction(async (tx) => {
      const list = await loadListForWrite(ctx, tx, input.listId);
      if (!LIST_TYPE_CAPABILITIES[list.type].sections) throw invalidInput("FIELD_NOT_ALLOWED_FOR_TYPE", "Este tipo de lista no tiene secciones", { field: "sectionId" });
      const sections = await findSections(tx, list.id);
      const existing = sections.find((section) => section.id === id);
      if (existing) {
        if (existing.name !== name) throw idConflict();
        return { section: toSection(existing), revision: list.revision };
      }
      if (sections.length >= MAX_SECTIONS_PER_LIST) throw invalidInput("SECTION_LIMIT_REACHED", "La lista ha alcanzado el máximo de secciones", { max: MAX_SECTIONS_PER_LIST });
      const row = await tx
        .insertInto("lists_section")
        .values({ id, listId: list.id, name, sortOrder: Math.max(0, ...sections.map((section) => section.sortOrder)) + 1, createdAt: ctx.now, updatedAt: ctx.now })
        .returningAll()
        .executeTakeFirstOrThrow();
      const revision = await bumpRevision(tx, list.id);
      await recordChanges(tx, ctx, [listChange(list), ...sectionChanges([id], "UPSERT", list)]);
      return { section: toSection(row), revision };
    });
  } catch (error) {
    // El `id` es de una sección de otra lista o de otro hogar: el mismo 409, sin decir cuál.
    throw isUniqueViolation(error, "lists_section_pkey") ? idConflict() : error;
  }
}

export async function updateSection(ctx: HouseholdContext, input: { listId: string; sectionId: string; name: string }): Promise<SectionResult> {
  requirePermission(ctx, "lists.list.update");
  const name = validName(input.name);
  return ctx.db.transaction(async (tx) => {
    const list = await loadListForWrite(ctx, tx, input.listId);
    const current = (await findSections(tx, list.id)).find((section) => section.id === input.sectionId);
    if (!current) throw sectionNotFound();
    if (current.name === name) return { section: toSection(current), revision: list.revision };
    const row = await tx.updateTable("lists_section").set({ name, updatedAt: ctx.now }).where("id", "=", current.id).returningAll().executeTakeFirstOrThrow();
    const revision = await bumpRevision(tx, list.id);
    await recordChanges(tx, ctx, [listChange(list), ...sectionChanges([row.id], "UPSERT", list)]);
    return { section: toSection(row), revision };
  });
}

/** Borra una sección; sus elementos se quedan, sin sección (CA2). */
export async function deleteSection(ctx: HouseholdContext, input: { listId: string; sectionId: string }): Promise<{ deleted: boolean; revision: number }> {
  requirePermission(ctx, "lists.list.update");
  return ctx.db.transaction(async (tx) => {
    const list = await loadListForWrite(ctx, tx, input.listId);
    const items = await tx.updateTable("lists_item").set({ sectionId: null, updatedAt: ctx.now }).where("listId", "=", list.id).where("sectionId", "=", input.sectionId).returning("id").execute();
    const deleted = await tx.deleteFrom("lists_section").where("id", "=", input.sectionId).where("listId", "=", list.id).returning("id").executeTakeFirst();
    if (!deleted) throw sectionNotFound();
    const revision = await bumpRevision(tx, list.id);
    await recordChanges(tx, ctx, [listChange(list), ...itemChanges(items.map((item) => item.id), "UPSERT", list), ...sectionChanges([deleted.id], "DELETE", list)]);
    return { deleted: true, revision };
  });
}

/** Reordena las secciones: misma tolerancia que las listas (RF-LIS-04 CA2). */
export async function reorderSections(ctx: HouseholdContext, input: OrderInput & { listId: string }): Promise<{ reordered: number; revision: number }> {
  requirePermission(ctx, "lists.list.update");
  return ctx.db.transaction(async (tx) => {
    const list = await loadListForWrite(ctx, tx, input.listId);
    const sections = new Map((await findSections(tx, list.id)).map((section) => [section.id, section.sortOrder]));
    const order = mergeOrder([...sections.keys()], input.order);
    const moved = order.flatMap((id, index) => (sections.get(id) === index + 1 ? [] : [{ id, sortOrder: index + 1 }]));
    if (moved.length === 0) return { reordered: order.length, revision: list.revision };
    for (const { id, sortOrder } of moved) await tx.updateTable("lists_section").set({ sortOrder, updatedAt: ctx.now }).where("id", "=", id).execute();
    const revision = await bumpRevision(tx, list.id);
    await recordChanges(tx, ctx, [listChange(list), ...sectionChanges(moved.map((section) => section.id), "UPSERT", list)]);
    return { reordered: order.length, revision };
  });
}
