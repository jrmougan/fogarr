import type { Page } from "@fogarr/core/contract";
import { NotFoundError, PolicyError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { cleanTagName, DEFAULT_TAG_COLOR, normalizeTagName, TAG_COLOR_PATTERN, TAG_NAME_MAX } from "@fogarr/module-expenses/domain/categories";
import type { Tag, TagCreateInput, TagUpdateInput } from "@fogarr/module-expenses/domain/types";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ExpenseInputError, isUniqueViolation, requireActiveHousehold } from "./errors";

// Etiquetas de color del hogar (docs/spec/02-gastos.md, RF-GAS-47).

const UNIQUE_NAME = "expenses_tag_householdId_nameNormalized_key";
const duplicateTag = () => new PolicyError("DUPLICATE_TAG", "Ya existe una etiqueta con ese nombre en el hogar");

function tagName(value: string): string {
  const name = cleanTagName(value);
  if (name.length < 1 || Array.from(name).length > TAG_NAME_MAX) throw new ExpenseInputError("INVALID_TAG_NAME", "El nombre debe tener entre 1 y 40 caracteres");
  return name;
}

function tagColor(value: string): string {
  const color = value.trim().toLowerCase();
  if (!TAG_COLOR_PATTERN.test(color)) throw new ExpenseInputError("INVALID_TAG_COLOR", "El color debe ser #rrggbb");
  return color;
}

export async function listTags(ctx: HouseholdContext): Promise<Page<Tag>> {
  const rows = await ctx.db.selectFrom("expenses_tag").select(["id", "name", "color"]).orderBy("nameNormalized", "asc").orderBy("id", "asc").execute();
  return { items: rows, nextCursor: null };
}

/** Crea una etiqueta. El nombre es único en el hogar sin distinguir mayúsculas: 409 `DUPLICATE_TAG`. */
export async function createTag(ctx: HouseholdContext, input: TagCreateInput): Promise<Tag> {
  requirePermission(ctx, "expenses.tag.manage");
  requireActiveHousehold(ctx);
  const tag = { id: createId(), name: tagName(input.name), color: input.color === undefined ? DEFAULT_TAG_COLOR : tagColor(input.color) };
  try {
    await ctx.db
      .insertInto("expenses_tag")
      .values({ ...tag, nameNormalized: normalizeTagName(tag.name), createdAt: ctx.now, updatedAt: ctx.now })
      .execute();
  } catch (error) {
    if (isUniqueViolation(error, UNIQUE_NAME)) throw duplicateTag();
    throw error;
  }
  return tag;
}

/** Renombra o cambia el color de una etiqueta. */
export async function updateTag(ctx: HouseholdContext, input: TagUpdateInput & { tagId: string }): Promise<Tag> {
  requirePermission(ctx, "expenses.tag.manage");
  requireActiveHousehold(ctx);
  const name = input.name === undefined ? undefined : tagName(input.name);
  const color = input.color === undefined ? undefined : tagColor(input.color);
  try {
    const row = await ctx.db
      .updateTable("expenses_tag")
      .set({ ...(name === undefined ? {} : { name, nameNormalized: normalizeTagName(name) }), ...(color === undefined ? {} : { color }), updatedAt: ctx.now })
      .where("id", "=", input.tagId)
      .returning(["id", "name", "color"])
      .executeTakeFirst();
    if (!row) throw new NotFoundError("Etiqueta no encontrada");
    return row;
  } catch (error) {
    if (isUniqueViolation(error, UNIQUE_NAME)) throw duplicateTag();
    throw error;
  }
}

/** Borra una etiqueta: desaparece de todos los gastos que la llevaban (sus vínculos caen en cascada). */
export async function removeTag(ctx: HouseholdContext, input: { tagId: string }): Promise<{ id: string }> {
  requirePermission(ctx, "expenses.tag.manage");
  requireActiveHousehold(ctx);
  const row = await ctx.db.deleteFrom("expenses_tag").where("id", "=", input.tagId).returning("id").executeTakeFirst();
  if (!row) throw new NotFoundError("Etiqueta no encontrada");
  return row;
}
