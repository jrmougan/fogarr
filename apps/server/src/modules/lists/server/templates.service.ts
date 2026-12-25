import type { Page } from "@fogarr/core/contract";
import { ValidationError } from "@fogarr/core/kernel";
import { createId, isClientId } from "@fogarr/core/lib/ids";
import { DEFAULT_LIST_TYPE, LIST_TYPE_CAPABILITIES } from "@fogarr/module-lists/domain/list-types";
import { normalizeItemName } from "@fogarr/module-lists/domain/normalize";
import { quantityFromDb } from "@fogarr/module-lists/domain/quantity";
import { MAX_ITEMS_PER_LIST, MAX_SECTIONS_PER_LIST, MAX_TEMPLATES } from "@fogarr/module-lists/domain/types";
import type { ListType, Template, TemplateApplied, TemplateCreateInput, TemplateItem, TemplateItemInput, TemplateSummary, TemplateUpdateInput } from "@fogarr/module-lists/domain/types";
import { isVisibleToHousehold } from "@fogarr/module-lists/domain/visibility";
import { instantFromDb, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { recordChanges } from "@/core/sync";
import { loadListForRead, loadListForWrite } from "./access";
import { aisleRules } from "./aisles.service";
import { itemChanges, listChange, sectionChanges } from "./changes";
import { idConflict, invalidInput, isUniqueViolation, templateNotFound } from "./errors";
import { validAisle, validDescription, validIcon, validItemName, validListName, validNote, validQuantity, validSectionName, validUnit } from "./item-fields";
import { bumpRevision, findItems, findSections, nextItemSortOrder, type ListRow, type TemplateItemRow, type TemplateRow } from "./lists.repo";

// Plantillas (docs/spec/03-listas.md, RF-LIS-21). Son del hogar: las ve cualquiera con acceso a Listas.
// No se replican, así que escribirlas no anota nada para la sincronización; aplicarlas, sí.
//
// Orden de bloqueo: lista → plantilla → regla de recurrencia. `addTemplateItems` lee la plantilla sin
// bloquearla: el trabajo de la recurrencia la llama con su regla ya bloqueada.

const LOCK = "lists.templates";

type TemplateContent = Omit<TemplateItem, "id">;

const toContent = (row: TemplateItemRow): TemplateContent => ({
  name: row.name,
  quantity: quantityFromDb(row.quantity),
  unit: row.unit,
  note: row.note,
  aisleKey: row.aisleKey,
  sectionName: row.sectionName,
});

const toSummary = (row: TemplateRow, itemCount: number): TemplateSummary => ({
  id: row.id,
  type: row.type,
  name: row.name,
  description: row.description,
  icon: row.icon,
  itemCount,
  createdByMemberId: row.createdByMemberId,
  createdAt: instantFromDb(row.createdAt),
  updatedAt: instantFromDb(row.updatedAt),
});

const findTemplateItems = (db: TenantDb, templateId: string): Promise<TemplateItemRow[]> =>
  db.selectFrom("lists_template_item").selectAll().where("templateId", "=", templateId).orderBy("sortOrder").orderBy("id").execute();

async function toTemplate(db: TenantDb, row: TemplateRow): Promise<Template> {
  const items = await findTemplateItems(db, row.id);
  return { ...toSummary(row, items.length), items: items.map((item) => ({ id: item.id, ...toContent(item) })) };
}

export async function listTemplates(ctx: HouseholdContext): Promise<Page<TemplateSummary>> {
  requirePermission(ctx, "lists.list.read");
  const [rows, counts] = await Promise.all([
    ctx.db.selectFrom("lists_template").selectAll().execute(),
    ctx.db.selectFrom("lists_template_item").select((eb) => ["templateId", eb.cast<number>(eb.fn.countAll(), "int4").as("count")]).groupBy("templateId").execute(),
  ]);
  const countOf = new Map(counts.map((row) => [row.templateId, Number(row.count)]));
  const items = rows.map((row) => toSummary(row, countOf.get(row.id) ?? 0)).sort((a, b) => a.name.localeCompare(b.name, "es") || a.id.localeCompare(b.id));
  return { items, nextCursor: null };
}

export async function getTemplate(ctx: HouseholdContext, input: { templateId: string }): Promise<Template> {
  requirePermission(ctx, "lists.list.read");
  const row = await ctx.db.selectFrom("lists_template").selectAll().where("id", "=", input.templateId).executeTakeFirst();
  if (!row) throw templateNotFound();
  return toTemplate(ctx.db, row);
}

/** Lo escrito a mano, con las reglas de los elementos de ese tipo de lista. Sin pasillo dicho, el que toque por el nombre. */
async function validItems(tx: TenantDb, type: ListType, inputs: readonly TemplateItemInput[]): Promise<TemplateContent[]> {
  const caps = LIST_TYPE_CAPABILITIES[type];
  const named = inputs.map((input) => ({ input, name: validItemName(input.name) }));
  const rules = await aisleRules(tx, { type }, named.map((item) => item.name));
  return named.map(({ input, name }) => ({
    name,
    quantity: validQuantity(caps, input.quantity),
    unit: validUnit(caps, input.unit),
    note: validNote(input.note),
    aisleKey: validAisle(caps, rules, input.aisleKey, name),
    sectionName: validSectionName(caps, input.sectionName),
  }));
}

/** Lo que una plantilla copia de una lista (CA1): ni marcas, ni asignaciones, ni fechas, ni foto, enlace o precio. */
async function itemsOfList(tx: TenantDb, listId: string): Promise<TemplateContent[]> {
  const [items, sections] = [await findItems(tx, listId), await findSections(tx, listId)];
  const sectionName = new Map(sections.map((section) => [section.id, section.name]));
  return items.map((item) => ({
    name: item.name,
    quantity: quantityFromDb(item.quantity),
    unit: item.unit,
    note: item.note,
    aisleKey: item.aisleKey,
    sectionName: item.sectionId === null ? null : (sectionName.get(item.sectionId) ?? null),
  }));
}

async function insertItems(tx: TenantDb, templateId: string, items: readonly TemplateContent[]): Promise<void> {
  if (items.length === 0) return;
  await tx.insertInto("lists_template_item").values(items.map((item, index) => ({ id: createId(), templateId, ...item, sortOrder: index + 1 }))).execute();
}

/**
 * Crea una plantilla, a mano o a partir de una lista (CA1). Guardar una lista que no ve todo el hogar
 * exige decir que se sabe que la plantilla sí se verá (CA5). Con el `id` del cliente, repetir la misma
 * alta devuelve la que ya está; de una lista no se compara el contenido, que ha podido cambiar.
 */
export async function createTemplate(ctx: HouseholdContext, input: TemplateCreateInput): Promise<Template> {
  requirePermission(ctx, "lists.template.manage");
  if (input.id !== undefined && !isClientId(input.id)) throw invalidInput("INVALID_ID", "El identificador de cliente no es un cuid2", { field: "id" });
  const { fromListId } = input;
  if (fromListId !== undefined && input.items !== undefined) throw new ValidationError("O a mano o a partir de una lista", { field: "items" });
  const name = validListName(input.name);
  const description = validDescription(input.description);
  const icon = validIcon(input.icon);
  const id = input.id ?? createId();
  try {
    return await ctx.db.transaction(async (tx) => {
      // Quién ve la lista no cambia mientras se copia.
      if (fromListId !== undefined) await tx.selectFrom("lists_list").select("id").where("id", "=", fromListId).forShare().execute();
      await tx.lockKey(LOCK);
      const type = input.type ?? DEFAULT_LIST_TYPE;
      const written = fromListId === undefined ? await validItems(tx, type, input.items ?? []) : null;

      if (input.id !== undefined) {
        const existing = await tx.selectFrom("lists_template").selectAll().where("id", "=", id).executeTakeFirst();
        if (existing) {
          const same =
            existing.createdByMemberId === ctx.member.id &&
            existing.name === name &&
            existing.description === description &&
            (input.icon === undefined || existing.icon === icon) &&
            (written === null || (existing.type === type && JSON.stringify((await findTemplateItems(tx, id)).map(toContent)) === JSON.stringify(written)));
          if (!same) throw idConflict();
          return toTemplate(tx, existing);
        }
      }

      const list = fromListId === undefined ? null : await loadListForRead(ctx, fromListId, tx);
      if (list && input.type !== undefined && input.type !== list.type) throw new ValidationError("La plantilla es del tipo de la lista", { field: "type" });
      if (list && !isVisibleToHousehold(list) && input.shareWithHousehold !== true) throw invalidInput("TEMPLATE_EXPOSES_LIST", "La plantilla la verá todo el hogar");
      const count = await tx.selectFrom("lists_template").select((eb) => eb.cast<number>(eb.fn.countAll(), "int4").as("count")).executeTakeFirst();
      if (Number(count?.count ?? 0) >= MAX_TEMPLATES) throw invalidInput("TEMPLATE_LIMIT_REACHED", "El hogar ha alcanzado el máximo de plantillas", { max: MAX_TEMPLATES });

      const row = await tx
        .insertInto("lists_template")
        .values({
          id,
          type: list?.type ?? type,
          name,
          description,
          icon: input.icon === undefined ? (list?.icon ?? null) : icon,
          createdByMemberId: ctx.member.id,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await insertItems(tx, id, list ? await itemsOfList(tx, list.id) : (written ?? []));
      await emit(ctx, "lists.template.created", { templateId: id }, { tx });
      return toTemplate(tx, row);
    });
  } catch (error) {
    // El `id` es de otro hogar (el cliente acotado no lo ve): el mismo 409, sin decir más.
    throw isUniqueViolation(error, "lists_template_pkey") ? idConflict() : error;
  }
}

/** Edita una plantilla (CA4): solo cambia lo que viene, y `items` sustituye a todos. El tipo no cambia. */
export async function updateTemplate(ctx: HouseholdContext, input: TemplateUpdateInput & { templateId: string }): Promise<Template> {
  requirePermission(ctx, "lists.template.manage");
  const { items } = input;
  const changes = {
    ...(input.name === undefined ? {} : { name: validListName(input.name) }),
    ...(input.description === undefined ? {} : { description: validDescription(input.description) }),
    ...(input.icon === undefined ? {} : { icon: validIcon(input.icon) }),
  };
  if (items === undefined && Object.keys(changes).length === 0) throw invalidInput("NOTHING_TO_UPDATE", "No hay nada que cambiar");
  return ctx.db.transaction(async (tx) => {
    const row = await tx.updateTable("lists_template").set({ ...changes, updatedAt: ctx.now }).where("id", "=", input.templateId).returningAll().executeTakeFirst();
    if (!row) throw templateNotFound();
    if (items !== undefined) {
      const content = await validItems(tx, row.type, items);
      await tx.deleteFrom("lists_template_item").where("templateId", "=", row.id).execute();
      await insertItems(tx, row.id, content);
    }
    return toTemplate(tx, row);
  });
}

/**
 * Borra una plantilla (CA4): las listas creadas con ella no cambian. Las reglas que la usan quedan en
 * pausa ANTES (RF-LIS-22 CA5): sin plantilla, la base de datos no admite una activa. Se sueltan en esa misma
 * sentencia: una segunda sobre la fila haría a PostgreSQL bloquear la lista, fuera de orden.
 */
export async function deleteTemplate(ctx: HouseholdContext, input: { templateId: string }): Promise<{ deleted: boolean }> {
  requirePermission(ctx, "lists.template.manage");
  return ctx.db.transaction(async (tx) => {
    const row = await tx.selectFrom("lists_template").select("id").where("id", "=", input.templateId).forUpdate().executeTakeFirst();
    if (!row) throw templateNotFound();
    await tx.updateTable("lists_recurrence").set({ isPaused: true, templateId: null, updatedAt: ctx.now }).where("templateId", "=", row.id).execute();
    await tx.deleteFrom("lists_template").where("id", "=", row.id).execute();
    await emit(ctx, "lists.template.deleted", { templateId: row.id }, { tx });
    return { deleted: true };
  });
}

/** Quién y cuándo añade: una petición o el trabajo de la recurrencia (`memberId: null`). */
export interface TemplateSource {
  now: Date;
  memberId: string | null;
}

/**
 * Añade a `list` (ya bloqueada, o recién insertada en `tx`) lo de la plantilla que no esté ya pendiente.
 * NO sube la revisión, ni anota la sincronización, ni emite: devuelve qué ha creado para que lo haga quien llama.
 * Si no cabe, falla ANTES de escribir nada.
 */
export async function addTemplateItems(source: TemplateSource, tx: TenantDb, list: ListRow, templateId: string): Promise<{ itemIds: string[]; sectionIds: string[]; skipped: number }> {
  // En UNA consulta: una edición a la vez se ve entera o no se ve.
  const rows = await tx
    .selectFrom("lists_template")
    .leftJoin("lists_template_item", "lists_template_item.templateId", "lists_template.id")
    .select([
      "lists_template.type",
      "lists_template_item.id as itemId",
      "lists_template_item.name",
      "lists_template_item.quantity",
      "lists_template_item.unit",
      "lists_template_item.note",
      "lists_template_item.aisleKey",
      "lists_template_item.sectionName",
    ])
    .where("lists_template.id", "=", templateId)
    .orderBy("lists_template_item.sortOrder")
    .orderBy("lists_template_item.id")
    .execute();
  const [template] = rows;
  if (!template) throw templateNotFound();
  if (template.type !== list.type) throw invalidInput("TEMPLATE_TYPE_MISMATCH", "La plantilla es de otro tipo de lista");

  const current = await tx.selectFrom("lists_item").select(["name", "isChecked"]).where("listId", "=", list.id).execute();
  const taken = new Set(current.filter((item) => !item.isChecked).map((item) => normalizeItemName(item.name)));
  const wanted: Array<(typeof rows)[number] & { name: string }> = [];
  let skipped = 0;
  for (const row of rows) {
    const { name } = row;
    if (name === null) continue; // Plantilla vacía.
    const key = normalizeItemName(name);
    if (taken.has(key)) {
      skipped += 1;
      continue;
    }
    taken.add(key);
    wanted.push({ ...row, name });
  }
  if (wanted.length === 0) return { itemIds: [], sectionIds: [], skipped };
  if (current.length + wanted.length > MAX_ITEMS_PER_LIST) throw invalidInput("ITEM_LIMIT_REACHED", "La lista ha alcanzado el máximo de elementos", { max: MAX_ITEMS_PER_LIST });

  const sections = await addMissingSections(source, tx, list, wanted.map((item) => item.sectionName));
  const rules = LIST_TYPE_CAPABILITIES[list.type].aisles ? await aisleRules(tx, list, []) : null;
  const sortOrder = await nextItemSortOrder(tx, list.id);
  const items = wanted.map((item, index) => ({
    id: createId(),
    listId: list.id,
    name: item.name,
    quantity: item.quantity,
    unit: item.unit,
    note: item.note,
    // Un pasillo que el hogar ha borrado desde entonces: sin pasillo.
    aisleKey: item.aisleKey !== null && rules?.isKnown(item.aisleKey) ? item.aisleKey : null,
    sectionId: item.sectionName === null ? null : (sections.byName.get(normalizeItemName(item.sectionName)) ?? null),
    sortOrder: sortOrder + index,
    createdByMemberId: source.memberId,
    createdAt: source.now,
    updatedAt: source.now,
  }));
  await tx.insertInto("lists_item").values(items).execute();
  return { itemIds: items.map((item) => item.id), sectionIds: sections.created, skipped };
}

/** Las secciones de la lista por su nombre, con las que faltaban ya creadas al final. La que no cabe no se crea. */
async function addMissingSections(source: TemplateSource, tx: TenantDb, list: ListRow, names: ReadonlyArray<string | null>): Promise<{ byName: Map<string, string>; created: string[] }> {
  const byName = new Map<string, string>();
  if (!LIST_TYPE_CAPABILITIES[list.type].sections || names.every((name) => name === null)) return { byName, created: [] };
  const existing = await findSections(tx, list.id);
  // De dos que se llaman igual vale la primera.
  for (const section of existing.toReversed()) byName.set(normalizeItemName(section.name), section.id);
  const created: string[] = [];
  let sortOrder = Math.max(0, ...existing.map((section) => section.sortOrder));
  for (const name of names) {
    if (name === null || byName.has(normalizeItemName(name)) || existing.length + created.length >= MAX_SECTIONS_PER_LIST) continue;
    const id = createId();
    sortOrder += 1;
    await tx.insertInto("lists_section").values({ id, listId: list.id, name, sortOrder, createdAt: source.now, updatedAt: source.now }).execute();
    byName.set(normalizeItemName(name), id);
    created.push(id);
  }
  return { byName, created };
}

/** «Añadir desde plantilla» (CA3). Repetirlo no duplica: la lista está bloqueada y lo pendiente no entra otra vez. */
export async function applyTemplate(ctx: HouseholdContext, input: { listId: string; templateId: string }): Promise<TemplateApplied> {
  requirePermission(ctx, "lists.item.create");
  return ctx.db.transaction(async (tx) => {
    const list = await loadListForWrite(ctx, tx, input.listId);
    const { itemIds, sectionIds, skipped } = await addTemplateItems({ now: ctx.now, memberId: ctx.member.id }, tx, list, input.templateId);
    if (itemIds.length === 0) return { added: 0, skipped, revision: list.revision };
    const revision = await bumpRevision(tx, list.id);
    await recordChanges(tx, ctx, [listChange(list), ...itemChanges(itemIds, "UPSERT", list), ...sectionChanges(sectionIds, "UPSERT", list)]);
    for (const itemId of itemIds) await emit(ctx, "lists.item.created", { listId: list.id, itemId }, { tx });
    return { added: itemIds.length, skipped, revision };
  });
}
