import { z } from "zod";
import { listProposalSchema } from "@fogarr/core/kernel";
import { isPlainDate } from "@fogarr/core/lib/dates";
import { openEnum } from "@fogarr/core/lib/open-enum";

// Esquemas de entrada y salida del módulo «Listas» (docs/spec/03-listas.md, apartados 4 y
// 5.2). Los servicios devuelven ESTOS tipos, nunca filas: la API, las páginas web y la
// aplicación ven el mismo modelo. Las entradas son laxas en longitudes (los límites reales y
// su código de error los aplica el servicio) y estrictas en forma.

/** docs/spec/03-listas.md, apartado 4.1. */
export const LIST_TYPES = ["SHOPPING", "TODO", "PACKING", "WISHLIST", "GENERIC"] as const;
export type ListType = (typeof LIST_TYPES)[number];

export const LIST_VISIBILITIES = ["HOUSEHOLD", "RESTRICTED", "PRIVATE"] as const;
export type ListVisibility = (typeof LIST_VISIBILITIES)[number];

/** Límites de texto (RF-LIS-01, RF-LIS-07, RF-LIS-08, RF-LIS-09). */
export const LIST_NAME_MAX = 60;
export const LIST_DESCRIPTION_MAX = 200;
export const ITEM_NAME_MAX = 120;
export const ITEM_UNIT_MAX = 20;
export const ITEM_NOTE_MAX = 500;
export const SECTION_NAME_MAX = 60;
/** Enlace de un deseo (RF-LIS-25). */
export const ITEM_URL_MAX = 2000;
/** Precio estimado máximo, en céntimos: 999 999,99. */
export const ITEM_PRICE_MAX_CENTS = 99_999_999;

/** Límites del apartado 10. */
export const MAX_ACTIVE_LISTS = 200;
export const MAX_ITEMS_PER_LIST = 500;
/** Como mucho tantos identificadores en una reordenación. */
export const MAX_ORDER_IDS = 1000;
export const MAX_SECTIONS_PER_LIST = 50;
export const MAX_TEMPLATES = 50;
/** Artículos que se recuerdan por hogar y tipo de lista (apartado 4.7). */
export const MAX_HISTORY_PER_TYPE = 1000;
/** Sugerencias al escribir y bloque «Frecuentes» (RF-LIS-20 CA1 y CA2). */
export const SUGGESTIONS_LIMIT = 6;
export const FREQUENT_LIMIT = 12;

const idSchema = z.string().min(1).max(64);
const plainDateSchema = z.string().refine(isPlainDate, "Fecha no válida (AAAA-MM-DD)");

/** Listas recurrentes (RF-LIS-22). */
export const RECURRENCE_MODES = ["RESET", "APPEND_TEMPLATE"] as const;
export type RecurrenceMode = (typeof RECURRENCE_MODES)[number];
export const RECURRENCE_UNITS = ["DAY", "WEEK", "MONTH"] as const;
export type RecurrenceUnit = (typeof RECURRENCE_UNITS)[number];
export const RECURRENCE_EVERY_MAX = 52;

// ---------------------------------------------------------------------------------------
// Salidas

/**
 * Resumen de una lista (RF-LIS-05 CA1), el que pinta el índice `/lists`. `itemCount`,
 * `checkedCount` y `myPendingCount` (pendientes asignados a quien consulta) los calcula el
 * servidor.
 */
export const listSummarySchema = z.object({
  id: z.string(),
  type: openEnum(LIST_TYPES),
  name: z.string(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  visibility: openEnum(LIST_VISIBILITIES),
  sortOrder: z.number().int(),
  archivedAt: z.string().nullable(),
  itemCount: z.number().int(),
  checkedCount: z.number().int(),
  /** @since 17 */
  description: z.string().nullable(),
  /** @since 17 Solo en las privadas: su propietario (que es quien consulta). */
  ownerMemberId: z.string().nullable(),
  /** @since 17 */
  createdByMemberId: z.string().nullable(),
  /** @since 17 Elementos pendientes asignados al miembro que consulta. */
  myPendingCount: z.number().int(),
  /** @since 17 Se incrementa con cada cambio de la lista o de sus elementos. */
  revision: z.number().int(),
  /** @since 17 Miembros con elementos pendientes asignados (los avatares de la tarjeta). */
  pendingAssigneeIds: z.array(z.string()),
  /** @since 17 */
  createdAt: z.string(),
  /** @since 17 */
  updatedAt: z.string(),
  /** @since 56 Con quién se comparte una `RESTRICTED`, además de quien la creó (RF-LIS-26). */
  sharedWithMemberIds: z.array(z.string()).default([]),
});
export type ListSummary = z.infer<typeof listSummarySchema>;

/** Una lista con todos sus campos: lo que devuelven el alta, la edición, archivar y restaurar. */
export const listSchema = listSummarySchema;
export type List = z.infer<typeof listSchema>;

/** Un elemento de lista (apartado 4.3). `quantity` es texto decimal («1.5»), nunca un número. */
export const listItemSchema = z.object({
  id: z.string(),
  listId: z.string(),
  name: z.string(),
  quantity: z.string().nullable(),
  unit: z.string().nullable(),
  note: z.string().nullable(),
  aisleKey: z.string().nullable(),
  isChecked: z.boolean(),
  checkedByMemberId: z.string().nullable(),
  checkedAt: z.string().nullable(),
  assignedToMemberId: z.string().nullable(),
  sortOrder: z.number().int(),
  createdByMemberId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  // Opcionales: un servidor anterior no los manda y lo guardado por la aplicación no los tiene.
  /** @since 53 Sección de la lista (RF-LIS-24). */
  sectionId: z.string().nullable().optional(),
  /** @since 53 Enlace de un deseo, solo `http` o `https` (RF-LIS-25). Lo escribe una persona. */
  url: z.string().nullable().optional(),
  /** @since 53 Precio estimado de un deseo, en céntimos de la moneda del hogar. Informativo. */
  estimatedPriceCents: z.number().int().nullable().optional(),
  /** @since 53 Foto (RF-LIS-28): se sirve como cualquier adjunto, solo a quien ve la lista. */
  photoAttachmentId: z.string().nullable().optional(),
  /** @since 56 Día en que toca, solo en listas de tareas (RF-LIS-23). */
  dueDate: z.string().nullable().optional(),
});
export type ListItem = z.infer<typeof listItemSchema>;

/** Sección con nombre de una lista (RF-LIS-24). */
export const listSectionSchema = z.object({ id: z.string(), name: z.string(), sortOrder: z.number().int() });
export type ListSection = z.infer<typeof listSectionSchema>;

export const sectionResultSchema = z.object({ section: listSectionSchema, revision: z.number().int() });
export type SectionResult = z.infer<typeof sectionResultSchema>;
export const sectionDeletedSchema = z.object({ deleted: z.boolean(), revision: z.number().int() });
export const sectionsReorderedSchema = z.object({ reordered: z.number().int(), revision: z.number().int() });

/** Instantánea de una lista (`lists.get`): todo lo que pinta el detalle, con su `revision`. */
export const listSnapshotSchema = z.object({
  list: listSchema,
  items: z.array(listItemSchema),
  sections: z.array(listSectionSchema),
  revision: z.number().int(),
});
export type ListSnapshot = z.infer<typeof listSnapshotSchema>;

/** Pasillo del vocabulario efectivo del hogar (`aisles.list`). La etiqueta de los de sistema se traduce con `lists.aisle.<key>`. */
export const aisleSchema = z.object({
  key: z.string(),
  /** Solo en los pasillos propios del hogar; `null` en los de sistema. */
  label: z.string().nullable(),
  emoji: z.string().nullable(),
  sortOrder: z.number().int(),
  isSystem: z.boolean(),
  isHidden: z.boolean(),
  /** @since 53 Las que ha puesto el hogar; las de sistema no salen. */
  keywords: z.array(z.string()).optional(),
});
export type Aisle = z.infer<typeof aisleSchema>;
export const aisleDeletedSchema = z.object({ deleted: z.boolean() });
export const aislesReorderedSchema = z.object({ reordered: z.number().int() });

/** Artículo sugerido (RF-LIS-20). No dice de qué lista viene ni quién lo añadió. */
export const suggestionSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** El que eligió una persona; `null` si ninguno. Al añadirla no se reenvía: el servidor pone el habitual. */
  aisleKey: z.string().nullable(),
  unit: z.string().nullable(),
  lastQuantity: z.string().nullable(),
});
export type Suggestion = z.infer<typeof suggestionSchema>;
export const suggestionHiddenSchema = z.object({ hidden: z.boolean() });
/** Artículo que el hogar ha dejado de sugerir (RF-LIS-20 CA5). */
export const hiddenSuggestionSchema = z.object({ id: z.string(), name: z.string(), type: openEnum(LIST_TYPES) });
export type HiddenSuggestion = z.infer<typeof hiddenSuggestionSchema>;
export const suggestionRestoredSchema = z.object({ restored: z.boolean() });

/** Plantilla (RF-LIS-21). La ve cualquiera con acceso a Listas. */
export const templateSummarySchema = z.object({
  id: z.string(),
  type: openEnum(LIST_TYPES),
  name: z.string(),
  description: z.string().nullable(),
  icon: z.string().nullable(),
  itemCount: z.number().int(),
  createdByMemberId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TemplateSummary = z.infer<typeof templateSummarySchema>;
export const templateItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  quantity: z.string().nullable(),
  unit: z.string().nullable(),
  note: z.string().nullable(),
  aisleKey: z.string().nullable(),
  sectionName: z.string().nullable(),
});
export type TemplateItem = z.infer<typeof templateItemSchema>;
export const templateSchema = templateSummarySchema.extend({ items: z.array(templateItemSchema) });
export type Template = z.infer<typeof templateSchema>;
export const templateDeletedSchema = z.object({ deleted: z.boolean() });
export const templateAppliedSchema = z.object({ added: z.number().int(), skipped: z.number().int(), revision: z.number().int() });
export type TemplateApplied = z.infer<typeof templateAppliedSchema>;

/** Regla de una lista recurrente (RF-LIS-22). */
export const recurrenceSchema = z.object({
  mode: openEnum(RECURRENCE_MODES),
  /** `null` en `RESET` y si su plantilla se ha borrado: entonces está en pausa hasta elegir otra (CA5). */
  templateId: z.string().nullable(),
  unit: openEnum(RECURRENCE_UNITS),
  every: z.number().int(),
  anchorDate: z.string(),
  /** Día en que toca, a las 06:00 del hogar. */
  nextRunDate: z.string(),
  lastRunAt: z.string().nullable(),
  isPaused: z.boolean(),
});
export type Recurrence = z.infer<typeof recurrenceSchema>;
export const recurrenceResultSchema = z.object({ recurrence: recurrenceSchema.nullable() });
export type RecurrenceResult = z.infer<typeof recurrenceResultSchema>;

export const itemResultSchema = z.object({ item: listItemSchema, revision: z.number().int() });
export type ItemResult = z.infer<typeof itemResultSchema>;

export const itemCheckResultSchema = z.object({ changed: z.boolean(), isChecked: z.boolean(), revision: z.number().int() });
export type ItemCheckResult = z.infer<typeof itemCheckResultSchema>;

export const itemDeletedSchema = z.object({ deleted: z.boolean(), revision: z.number().int() });
export const listDeletedSchema = z.object({ deleted: z.boolean() });
export const listsReorderedSchema = z.object({ reordered: z.number().int() });
export const itemsReorderedSchema = z.object({ reordered: z.number().int(), revision: z.number().int() });
export const clearCheckedSchema = z.object({ cleared: z.number().int(), revision: z.number().int() });
export const resetListSchema = z.object({ reset: z.number().int(), revision: z.number().int() });

// ---------------------------------------------------------------------------------------
// Entradas

/** Filtros del índice (RF-LIS-05 CA3). `cursor` y `limit` se aceptan y no paginan: la colección es pequeña. */
export const listListInputSchema = z.object({
  /** @since 17 */
  type: z.enum(LIST_TYPES).optional(),
  /** @since 17 `true`: solo las archivadas; si no, solo las activas. */
  archived: z.enum(["true", "false"]).optional(),
});
export type ListListInput = z.infer<typeof listListInputSchema>;

const visibilityInputSchema = z.enum(["HOUSEHOLD", "RESTRICTED", "PRIVATE"]);
/** Con quién se comparte, sin contar a quien la creó. Solo con `visibility: "RESTRICTED"`. */
const sharedWithSchema = z.array(idSchema).max(100);

export const listCreateInputSchema = z.object({
  name: z.string().max(1000),
  type: z.enum(LIST_TYPES).optional(),
  description: z.string().max(10_000).nullable().optional(),
  icon: z.string().max(64).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  visibility: visibilityInputSchema.optional(),
  /** @since 56 */
  sharedWithMemberIds: sharedWithSchema.optional(),
  /** @since 56 Un cuid2 del cliente: repetir la petición no crea otra lista. */
  id: idSchema.optional(),
  /** @since 56 Nace con los elementos de esta plantilla, y de su tipo (RF-LIS-21 CA2). */
  templateId: idSchema.optional(),
});
export type ListCreateInput = z.infer<typeof listCreateInputSchema>;

/** Edición de una lista (RF-LIS-03 CA1). `type` se rechaza con 422 `LIST_TYPE_IMMUTABLE` (RF-LIS-01 CA4). */
export const listUpdateInputSchema = z.object({
  name: z.string().max(1000).optional(),
  description: z.string().max(10_000).nullable().optional(),
  icon: z.string().max(64).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  visibility: visibilityInputSchema.optional(),
  /** @since 56 */
  sharedWithMemberIds: sharedWithSchema.optional(),
  type: z.string().max(32).optional(),
});
export type ListUpdateInput = z.infer<typeof listUpdateInputSchema>;

/** Con quién se comparte una `RESTRICTED`: la lista entera, no lo que cambia (RF-LIS-26 CA2). */
export const listMembersInputSchema = z.object({ memberIds: sharedWithSchema });
export type ListMembersInput = z.infer<typeof listMembersInputSchema>;

export const orderInputSchema = z.object({ order: z.array(idSchema).max(MAX_ORDER_IDS) });
export type OrderInput = z.infer<typeof orderInputSchema>;

/** Cantidad: texto decimal («1,5» o «1.5») o número (RF-LIS-08 CA1). */
const quantityInputSchema = z.union([z.string().max(32), z.number()]).nullable();

/**
 * Alta de un elemento (RF-LIS-07). `id` es un cuid2 generado por el cliente (CA5). Sin
 * `aisleKey` el servidor lo autoasigna; con `null` o `""` queda sin pasillo (RF-LIS-14 CA1).
 */
export const itemCreateInputSchema = z.object({
  id: idSchema.optional(),
  name: z.string().max(1000),
  quantity: quantityInputSchema.optional(),
  unit: z.string().max(200).nullable().optional(),
  note: z.string().max(10_000).nullable().optional(),
  aisleKey: z.string().max(200).nullable().optional(),
  assignedToMemberId: idSchema.nullable().optional(),
  /** @since 53 Sección de esta lista (tareas, equipaje y genérica). */
  sectionId: idSchema.nullable().optional(),
  /** @since 53 Solo en listas de deseos. */
  url: z.string().max(10_000).nullable().optional(),
  /** @since 53 Solo en listas de deseos: céntimos enteros. */
  estimatedPriceCents: z.number().int().nullable().optional(),
  /** @since 56 Solo en listas de tareas. */
  dueDate: plainDateSchema.nullable().optional(),
});
export type ItemCreateInput = z.infer<typeof itemCreateInputSchema>;

/** Edición de un elemento (RF-LIS-09 CA1): solo cambia lo que viene; `null` borra el campo. */
export const itemUpdateInputSchema = itemCreateInputSchema
  .omit({ id: true })
  .partial()
  .extend({
    /** @since 53 Una imagen ya subida (`core.attachments.upload`); `null` la quita (RF-LIS-28). */
    photoAttachmentId: idSchema.nullable().optional(),
  });
export type ItemUpdateInput = z.infer<typeof itemUpdateInputSchema>;

/** Alta de una sección: con el `id` del cliente, repetirla no crea otra. */
export const sectionCreateInputSchema = z.object({ id: idSchema.optional(), name: z.string().max(1000) });
export type SectionCreateInput = z.infer<typeof sectionCreateInputSchema>;
export const sectionUpdateInputSchema = z.object({ name: z.string().max(1000) });

/** Alta o edición de un pasillo (RF-LIS-27): solo cambia lo que viene. `label`, solo en los propios. */
export const aisleUpsertInputSchema = z.object({
  label: z.string().max(1000).optional(),
  emoji: z.string().max(64).nullable().optional(),
  isHidden: z.boolean().optional(),
  keywords: z.array(z.string().max(1000)).max(1000).optional(),
});
export type AisleUpsertInput = z.infer<typeof aisleUpsertInputSchema>;

/** Sugerencias (RF-LIS-20): con `q`, las que casan; sin ella, las más usadas. */
export const suggestionListInputSchema = z.object({
  type: z.enum(["SHOPPING", "PACKING"]).optional(),
  q: z.string().max(200).optional(),
  /** Lista abierta: no se sugiere lo que ya tiene pendiente. 404 si el miembro no la ve. */
  excludeListId: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
export type SuggestionListInput = z.infer<typeof suggestionListInputSchema>;

/** Elemento de una plantilla: sin marcas, asignaciones ni fechas (RF-LIS-21 CA1). */
export const templateItemInputSchema = z.object({
  name: z.string().max(1000),
  quantity: quantityInputSchema.optional(),
  unit: z.string().max(200).nullable().optional(),
  note: z.string().max(10_000).nullable().optional(),
  aisleKey: z.string().max(200).nullable().optional(),
  sectionName: z.string().max(1000).nullable().optional(),
});
export type TemplateItemInput = z.infer<typeof templateItemInputSchema>;

/** Alta de una plantilla: escrita a mano (`type` e `items`) o a partir de una lista (`fromListId`). */
export const templateCreateInputSchema = z.object({
  /** Un cuid2 del cliente: repetir la petición no crea otra. */
  id: idSchema.optional(),
  name: z.string().max(1000),
  description: z.string().max(10_000).nullable().optional(),
  icon: z.string().max(64).nullable().optional(),
  type: z.enum(LIST_TYPES).optional(),
  items: z.array(templateItemInputSchema).max(MAX_ITEMS_PER_LIST).optional(),
  fromListId: idSchema.optional(),
  /** Quien guarda una lista que no ve todo el hogar sabe que la plantilla sí se verá (CA5). */
  shareWithHousehold: z.boolean().optional(),
});
export type TemplateCreateInput = z.infer<typeof templateCreateInputSchema>;

/** Edición: solo cambia lo que viene; `items` sustituye a todos. */
export const templateUpdateInputSchema = z.object({
  name: z.string().max(1000).optional(),
  description: z.string().max(10_000).nullable().optional(),
  icon: z.string().max(64).nullable().optional(),
  items: z.array(templateItemInputSchema).max(MAX_ITEMS_PER_LIST).optional(),
});
export type TemplateUpdateInput = z.infer<typeof templateUpdateInputSchema>;
export const templateApplyInputSchema = z.object({ templateId: idSchema });

export const recurrenceInputSchema = z.object({
  mode: z.enum(RECURRENCE_MODES),
  /** Obligatoria en `APPEND_TEMPLATE`, y del tipo de la lista. */
  templateId: idSchema.nullable().optional(),
  unit: z.enum(RECURRENCE_UNITS),
  every: z.number().int().min(1).max(RECURRENCE_EVERY_MAX),
  anchorDate: plainDateSchema,
  isPaused: z.boolean().optional(),
});
export type RecurrenceInput = z.infer<typeof recurrenceInputSchema>;

// ---------------------------------------------------------------------------------------
// Eventos (apartado 9.1)

export const listCreatedEventSchema = z.object({ listId: z.string(), type: z.string(), visibility: z.string() });
export const listUpdatedEventSchema = z.object({ listId: z.string(), fields: z.array(z.string()) });
export const listRefEventSchema = z.object({ listId: z.string() });
export const listDeletedEventSchema = z.object({ listId: z.string(), name: z.string(), itemCount: z.number().int() });
export const listCheckedClearedEventSchema = z.object({ listId: z.string(), cleared: z.number().int() });
export const listResetEventSchema = z.object({ listId: z.string(), reset: z.number().int(), source: z.enum(["manual", "recurrence"]) });
export const recurrenceExecutedEventSchema = z.object({ listId: z.string(), mode: z.enum(RECURRENCE_MODES), affected: z.number().int() });
export const templateRefEventSchema = z.object({ templateId: z.string() });
export const itemRefEventSchema = z.object({ listId: z.string(), itemId: z.string() });
export const itemCheckedEventSchema = z.object({ listId: z.string(), itemId: z.string(), memberId: z.string() });
export const itemAssignedEventSchema = z.object({ listId: z.string(), itemId: z.string(), assignedToMemberId: z.string().nullable() });

// ---------------------------------------------------------------------------------------
// Sincronización (RF-NUC-161, RF-LIS-17; apartado 6.6): `data` de cada tipo de entidad del
// ámbito `lists` en `GET …/sync`.

/** Una lista en la réplica: sin los recuentos, que se calculan sobre los elementos replicados. */
export const syncListSchema = listSchema.omit({ itemCount: true, checkedCount: true, myPendingCount: true, pendingAssigneeIds: true });
export type SyncList = z.infer<typeof syncListSchema>;

/** Una sección en la réplica (RF-LIS-24): la ven quienes ven su lista. */
export const syncSectionSchema = listSectionSchema.extend({ listId: z.string(), createdAt: z.string(), updatedAt: z.string() });
export type SyncSection = z.infer<typeof syncSectionSchema>;

/** Lo que el hogar ha cambiado de un pasillo, o uno propio (RF-LIS-27). El resto está en el código. */
export const syncAisleSchema = z.object({
  id: z.string(),
  key: z.string(),
  label: z.string().nullable(),
  emoji: z.string().nullable(),
  sortOrder: z.number().int(),
  isHidden: z.boolean(),
  keywords: z.array(z.string()),
});
export type SyncAisle = z.infer<typeof syncAisleSchema>;

/** Un artículo recordado (RF-LIS-20 CA6), también los que ya no se sugieren: su pasillo se conserva. */
export const syncItemHistorySchema = z.object({
  id: z.string(),
  type: openEnum(LIST_TYPES),
  normalizedName: z.string(),
  displayName: z.string(),
  aisleKey: z.string().nullable(),
  isAisleManual: z.boolean(),
  unit: z.string().nullable(),
  lastQuantity: z.string().nullable(),
  useCount: z.number().int(),
  lastUsedAt: z.string(),
  isHidden: z.boolean(),
});
export type SyncItemHistory = z.infer<typeof syncItemHistorySchema>;

/**
 * Esquema de `data` de cada tipo que replica Listas. `listProposal` es una propuesta PENDIENTE de
 * otro módulo (RF-LIS-36): la tabla es del núcleo, pero viaja con Listas.
 */
export const LISTS_SYNC_SCHEMAS = {
  list: syncListSchema,
  listItem: listItemSchema,
  listProposal: listProposalSchema,
  listSection: syncSectionSchema,
  listAisle: syncAisleSchema,
  itemHistory: syncItemHistorySchema,
} as const;
export type ListsSyncEntityType = keyof typeof LISTS_SYNC_SCHEMAS;
