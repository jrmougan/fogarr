// Contrato de API del módulo «Listas» (oRPC, contract-first con rutas REST reales).
// Rutas bajo /api/v1/households/{householdId}/lists. Especificación: docs/spec/03-listas.md,
// apartado 5.2.
//
// Cada procedimiento declara `module`, `permission` y `since`; los
// encolables sin conexión, `offline: true` (solo los que dice la especificación: los de
// elementos y reordenar listas).
import { z } from "zod";
import { base, householdParams, householdRoute, pageOf, pageQuerySchema } from "@fogarr/core/contract";
import {
  aisleDeletedSchema,
  aisleSchema,
  aislesReorderedSchema,
  aisleUpsertInputSchema,
  clearCheckedSchema,
  itemCheckResultSchema,
  itemCreateInputSchema,
  itemDeletedSchema,
  itemResultSchema,
  itemsReorderedSchema,
  itemUpdateInputSchema,
  listCreateInputSchema,
  listDeletedSchema,
  listListInputSchema,
  listSchema,
  listsReorderedSchema,
  listSnapshotSchema,
  listSummarySchema,
  listUpdateInputSchema,
  orderInputSchema,
  resetListSchema,
  sectionCreateInputSchema,
  sectionDeletedSchema,
  sectionResultSchema,
  sectionsReorderedSchema,
  sectionUpdateInputSchema,
  suggestionHiddenSchema,
  suggestionListInputSchema,
  suggestionSchema,
  hiddenSuggestionSchema,
  listMembersInputSchema,
  recurrenceInputSchema,
  recurrenceResultSchema,
  suggestionRestoredSchema,
  templateAppliedSchema,
  templateApplyInputSchema,
  templateCreateInputSchema,
  templateDeletedSchema,
  templateSchema,
  templateSummarySchema,
  templateUpdateInputSchema,
} from "../domain/types";

const listParams = householdParams.extend({ listId: z.string().min(1).max(64) });
const sectionParams = listParams.extend({ sectionId: z.string().min(1).max(64) });
const aisleParams = householdParams.extend({ key: z.string().min(1).max(64) });
const templateParams = householdParams.extend({ templateId: z.string().min(1).max(64) });
const itemParams = listParams.extend({ itemId: z.string().min(1).max(64) });

const unprocessable = (message: string) => ({ status: 422, message }) as const;

/** La lista no existe, es de otro hogar o NO ES VISIBLE para el miembro: mismo 404 (apartado 5.2). */
const LIST_NOT_FOUND = { status: 404, message: "Lista no encontrada" } as const;
const ITEM_NOT_FOUND = { status: 404, message: "Elemento no encontrado" } as const;
const SECTION_NOT_FOUND = { status: 404, message: "Sección no encontrada" } as const;
const LIST_ARCHIVED = { status: 409, message: "La lista está archivada" } as const;
const ID_CONFLICT = { status: 409, message: "Ese identificador ya está en uso" } as const;
const LIST_LIMIT_REACHED = unprocessable("El hogar ha alcanzado el máximo de listas activas");
const ITEM_LIMIT_REACHED = unprocessable("La lista ha alcanzado el máximo de elementos");

const LIST_INPUT_ERRORS = {
  NOTHING_TO_UPDATE: unprocessable("No hay nada que cambiar"),
  LIST_TYPE_IMMUTABLE: unprocessable("El tipo de una lista no se puede cambiar"),
} as const;

const ITEM_INPUT_ERRORS = {
  INVALID_AISLE: unprocessable("Ese pasillo no existe"),
  FIELD_NOT_ALLOWED_FOR_TYPE: unprocessable("Ese campo no existe en este tipo de lista"),
  ASSIGNEE_NOT_ALLOWED: unprocessable("No se puede asignar a ese miembro"),
  INVALID_ID: unprocessable("El identificador no es válido"),
  INVALID_SECTION: unprocessable("Esa sección no es de esta lista"),
} as const;

const INVALID_MEMBERS = unprocessable("No se puede compartir con ese miembro");
const NOT_RESTRICTED = unprocessable("Solo se eligen personas en una lista compartida con algunas");
const TEMPLATE_NOT_FOUND = { status: 404, message: "Plantilla no encontrada" } as const;
const TEMPLATE_TYPE_MISMATCH = unprocessable("La plantilla es de otro tipo de lista");
const TEMPLATE_ERRORS = {
  INVALID_AISLE: ITEM_INPUT_ERRORS.INVALID_AISLE,
  FIELD_NOT_ALLOWED_FOR_TYPE: ITEM_INPUT_ERRORS.FIELD_NOT_ALLOWED_FOR_TYPE,
} as const;

const PHOTO_ERRORS = { INVALID_PHOTO: unprocessable("La foto no es válida") } as const;

export const listsContract = {
  lists: {
    list: base
      .meta({ module: "lists", permission: "lists.list.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/lists/lists"), summary: "Listas visibles del hogar, con sus recuentos" })
      // `cursor` y `limit` se aceptan desde la revisión 1 y no paginan: devuelve todas (como mucho 200 activas).
      .input(householdParams.extend(pageQuerySchema.shape).extend(listListInputSchema.shape))
      .output(pageOf(listSummarySchema)),
    create: base
      .meta({ module: "lists", permission: "lists.list.create", since: 17 })
      .errors({ LIST_LIMIT_REACHED, ID_CONFLICT, INVALID_ID: ITEM_INPUT_ERRORS.INVALID_ID, INVALID_MEMBERS, NOT_RESTRICTED, TEMPLATE_NOT_FOUND, TEMPLATE_TYPE_MISMATCH })
      .route({ method: "POST", path: householdRoute("/lists/lists"), successStatus: 201, summary: "Crea una lista" })
      .input(householdParams.extend(listCreateInputSchema.shape))
      .output(listSchema),
    reorder: base
      .meta({ module: "lists", permission: "lists.list.update", since: 17, offline: true })
      .route({ method: "PUT", path: householdRoute("/lists/lists/order"), summary: "Reordena las listas activas; las no incluidas van al final" })
      .input(householdParams.extend(orderInputSchema.shape))
      .output(listsReorderedSchema),
    get: base
      .meta({ module: "lists", permission: "lists.list.read", since: 17 })
      .errors({ LIST_NOT_FOUND })
      .route({ method: "GET", path: householdRoute("/lists/lists/{listId}"), summary: "Instantánea de una lista: la lista, sus elementos y su revisión" })
      .input(listParams)
      .output(listSnapshotSchema),
    update: base
      .meta({ module: "lists", permission: "lists.list.update", since: 17 })
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED, INVALID_MEMBERS, NOT_RESTRICTED, ...LIST_INPUT_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/lists/lists/{listId}"), summary: "Renombra o edita una lista, o cambia su visibilidad" })
      .input(listParams.extend(listUpdateInputSchema.shape))
      .output(listSchema),
    delete: base
      .meta({ module: "lists", permission: "lists.list.delete", since: 17 })
      .errors({ LIST_NOT_FOUND })
      .route({ method: "DELETE", path: householdRoute("/lists/lists/{listId}"), summary: "Borra una lista con sus elementos" })
      .input(listParams)
      .output(listDeletedSchema),
    archive: base
      .meta({ module: "lists", permission: "lists.list.update", since: 17 })
      .errors({ LIST_NOT_FOUND })
      .route({ method: "POST", path: householdRoute("/lists/lists/{listId}/archive"), summary: "Archiva una lista (solo lectura)" })
      .input(listParams)
      .output(listSchema),
    restore: base
      .meta({ module: "lists", permission: "lists.list.update", since: 17 })
      .errors({ LIST_NOT_FOUND, LIST_LIMIT_REACHED })
      .route({ method: "POST", path: householdRoute("/lists/lists/{listId}/restore"), summary: "Restaura una lista archivada" })
      .input(listParams)
      .output(listSchema),
    clearChecked: base
      .meta({ module: "lists", permission: "lists.item.delete", since: 17 })
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/lists/lists/{listId}/clear-checked"), summary: "Borra los elementos marcados" })
      .input(listParams)
      .output(clearCheckedSchema),
    reset: base
      .meta({ module: "lists", permission: "lists.item.check", since: 17 })
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/lists/lists/{listId}/reset"), summary: "Desmarca todos los elementos" })
      .input(listParams)
      .output(resetListSchema),
    setMembers: base
      .meta({ module: "lists", permission: "lists.list.update", since: 56 })
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED, INVALID_MEMBERS, NOT_RESTRICTED })
      .route({ method: "PUT", path: householdRoute("/lists/lists/{listId}/members"), summary: "Cambia con quién se comparte una lista restringida (solo quien la creó)" })
      .input(listParams.extend(listMembersInputSchema.shape))
      .output(listSchema),
    applyTemplate: base
      .meta({ module: "lists", permission: "lists.item.create", since: 56 })
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED, ITEM_LIMIT_REACHED, TEMPLATE_NOT_FOUND, TEMPLATE_TYPE_MISMATCH })
      .route({ method: "POST", path: householdRoute("/lists/lists/{listId}/apply-template"), summary: "Añade los elementos de una plantilla que no estén ya pendientes" })
      .input(listParams.extend(templateApplyInputSchema.shape))
      .output(templateAppliedSchema),
  },
  recurrence: {
    get: base
      .meta({ module: "lists", permission: "lists.list.read", since: 56 })
      .errors({ LIST_NOT_FOUND })
      .route({ method: "GET", path: householdRoute("/lists/lists/{listId}/recurrence"), summary: "Cada cuánto se repite una lista, si se repite" })
      .input(listParams)
      .output(recurrenceResultSchema),
    set: base
      .meta({ module: "lists", permission: "lists.recurrence.manage", since: 56 })
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED, TEMPLATE_NOT_FOUND, TEMPLATE_TYPE_MISMATCH })
      .route({ method: "PUT", path: householdRoute("/lists/lists/{listId}/recurrence"), summary: "Fija, pausa o reanuda la repetición de una lista" })
      .input(listParams.extend(recurrenceInputSchema.shape))
      .output(recurrenceResultSchema),
    remove: base
      .meta({ module: "lists", permission: "lists.recurrence.manage", since: 56 })
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED })
      .route({ method: "DELETE", path: householdRoute("/lists/lists/{listId}/recurrence"), summary: "Una lista deja de repetirse" })
      .input(listParams)
      .output(recurrenceResultSchema),
  },
  templates: {
    list: base
      .meta({ module: "lists", permission: "lists.list.read", since: 56 })
      .route({ method: "GET", path: householdRoute("/lists/templates"), summary: "Plantillas del hogar" })
      .input(householdParams)
      .output(pageOf(templateSummarySchema)),
    create: base
      .meta({ module: "lists", permission: "lists.template.manage", since: 56 })
      .errors({ LIST_NOT_FOUND, ID_CONFLICT, INVALID_ID: ITEM_INPUT_ERRORS.INVALID_ID, TEMPLATE_LIMIT_REACHED: unprocessable("El hogar ha alcanzado el máximo de plantillas"), TEMPLATE_EXPOSES_LIST: unprocessable("La plantilla la verá todo el hogar"), ...TEMPLATE_ERRORS })
      .route({ method: "POST", path: householdRoute("/lists/templates"), successStatus: 201, summary: "Crea una plantilla, a mano o a partir de una lista" })
      .input(householdParams.extend(templateCreateInputSchema.shape))
      .output(templateSchema),
    get: base
      .meta({ module: "lists", permission: "lists.list.read", since: 56 })
      .errors({ TEMPLATE_NOT_FOUND })
      .route({ method: "GET", path: householdRoute("/lists/templates/{templateId}"), summary: "Una plantilla con sus elementos" })
      .input(templateParams)
      .output(templateSchema),
    update: base
      .meta({ module: "lists", permission: "lists.template.manage", since: 56 })
      .errors({ TEMPLATE_NOT_FOUND, NOTHING_TO_UPDATE: LIST_INPUT_ERRORS.NOTHING_TO_UPDATE, ...TEMPLATE_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/lists/templates/{templateId}"), summary: "Edita una plantilla; `items` sustituye a todos" })
      .input(templateParams.extend(templateUpdateInputSchema.shape))
      .output(templateSchema),
    delete: base
      .meta({ module: "lists", permission: "lists.template.manage", since: 56 })
      .errors({ TEMPLATE_NOT_FOUND })
      .route({ method: "DELETE", path: householdRoute("/lists/templates/{templateId}"), summary: "Borra una plantilla; las listas creadas con ella no cambian" })
      .input(templateParams)
      .output(templateDeletedSchema),
  },
  items: {
    create: base
      .meta({ module: "lists", permission: "lists.item.create", since: 17, offline: true })
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED, ID_CONFLICT, ITEM_LIMIT_REACHED, ...ITEM_INPUT_ERRORS })
      .route({ method: "POST", path: householdRoute("/lists/lists/{listId}/items"), successStatus: 201, summary: "Añade un elemento (acepta un id de cliente)" })
      .input(listParams.extend(itemCreateInputSchema.shape))
      .output(itemResultSchema),
    update: base
      .meta({ module: "lists", permission: "lists.item.update", since: 17, offline: true })
      .errors({ LIST_NOT_FOUND, ITEM_NOT_FOUND, LIST_ARCHIVED, NOTHING_TO_UPDATE: LIST_INPUT_ERRORS.NOTHING_TO_UPDATE, ...ITEM_INPUT_ERRORS, ...PHOTO_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/lists/lists/{listId}/items/{itemId}"), summary: "Edita un elemento campo a campo" })
      .input(itemParams.extend(itemUpdateInputSchema.shape))
      .output(itemResultSchema),
    delete: base
      .meta({ module: "lists", permission: "lists.item.delete", since: 17, offline: true })
      .errors({ LIST_NOT_FOUND, ITEM_NOT_FOUND, LIST_ARCHIVED })
      .route({ method: "DELETE", path: householdRoute("/lists/lists/{listId}/items/{itemId}"), summary: "Borra un elemento" })
      .input(itemParams)
      .output(itemDeletedSchema),
    check: base
      .meta({ module: "lists", permission: "lists.item.check", since: 17, offline: true })
      .errors({ LIST_NOT_FOUND, ITEM_NOT_FOUND, LIST_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/lists/lists/{listId}/items/{itemId}/check"), summary: "Marca un elemento (intención: repetirlo no cambia nada)" })
      .input(itemParams)
      .output(itemCheckResultSchema),
    uncheck: base
      .meta({ module: "lists", permission: "lists.item.check", since: 17, offline: true })
      .errors({ LIST_NOT_FOUND, ITEM_NOT_FOUND, LIST_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/lists/lists/{listId}/items/{itemId}/uncheck"), summary: "Desmarca un elemento (intención: repetirlo no cambia nada)" })
      .input(itemParams)
      .output(itemCheckResultSchema),
    reorder: base
      .meta({ module: "lists", permission: "lists.item.update", since: 17, offline: true })
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED })
      .route({ method: "PUT", path: householdRoute("/lists/lists/{listId}/items/order"), summary: "Reordena los elementos; los no incluidos van al final" })
      .input(listParams.extend(orderInputSchema.shape))
      .output(itemsReorderedSchema),
  },
  sections: {
    create: base
      .meta({ module: "lists", permission: "lists.list.update", since: 53 })
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED, ID_CONFLICT, INVALID_ID: ITEM_INPUT_ERRORS.INVALID_ID, FIELD_NOT_ALLOWED_FOR_TYPE: ITEM_INPUT_ERRORS.FIELD_NOT_ALLOWED_FOR_TYPE, SECTION_LIMIT_REACHED: unprocessable("La lista ha alcanzado el máximo de secciones") })
      .route({ method: "POST", path: householdRoute("/lists/lists/{listId}/sections"), successStatus: 201, summary: "Añade una sección a una lista (acepta un id de cliente)" })
      .input(listParams.extend(sectionCreateInputSchema.shape))
      .output(sectionResultSchema),
    reorder: base
      .meta({ module: "lists", permission: "lists.list.update", since: 53 })
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED })
      .route({ method: "PUT", path: householdRoute("/lists/lists/{listId}/sections/order"), summary: "Reordena las secciones; las no incluidas van al final" })
      .input(listParams.extend(orderInputSchema.shape))
      .output(sectionsReorderedSchema),
    update: base
      .meta({ module: "lists", permission: "lists.list.update", since: 53 })
      .errors({ LIST_NOT_FOUND, SECTION_NOT_FOUND, LIST_ARCHIVED })
      .route({ method: "PATCH", path: householdRoute("/lists/lists/{listId}/sections/{sectionId}"), summary: "Renombra una sección" })
      .input(sectionParams.extend(sectionUpdateInputSchema.shape))
      .output(sectionResultSchema),
    delete: base
      .meta({ module: "lists", permission: "lists.list.update", since: 53 })
      .errors({ LIST_NOT_FOUND, SECTION_NOT_FOUND, LIST_ARCHIVED })
      .route({ method: "DELETE", path: householdRoute("/lists/lists/{listId}/sections/{sectionId}"), summary: "Borra una sección; sus elementos quedan sin sección" })
      .input(sectionParams)
      .output(sectionDeletedSchema),
  },
  suggestions: {
    list: base
      .meta({ module: "lists", permission: "lists.list.read", since: 53 })
      .errors({ LIST_NOT_FOUND })
      .route({ method: "GET", path: householdRoute("/lists/suggestions"), summary: "Artículos usados en las listas de todo el hogar: los que casan con `q` o, sin ella, los más usados" })
      .input(householdParams.extend(suggestionListInputSchema.shape))
      .output(pageOf(suggestionSchema)),
    hide: base
      .meta({ module: "lists", permission: "lists.item.update", since: 53 })
      .route({ method: "DELETE", path: householdRoute("/lists/suggestions/{historyId}"), summary: "Deja de sugerir un artículo a todo el hogar" })
      .input(householdParams.extend({ historyId: z.string().min(1).max(64) }))
      .output(suggestionHiddenSchema),
    listHidden: base
      .meta({ module: "lists", permission: "lists.item.update", since: 56 })
      .route({ method: "GET", path: householdRoute("/lists/hidden-suggestions"), summary: "Artículos que el hogar ha dejado de sugerir" })
      .input(householdParams)
      .output(pageOf(hiddenSuggestionSchema)),
    restore: base
      .meta({ module: "lists", permission: "lists.item.update", since: 56 })
      .route({ method: "POST", path: householdRoute("/lists/suggestions/{historyId}/restore"), summary: "Vuelve a sugerir un artículo a todo el hogar" })
      .input(householdParams.extend({ historyId: z.string().min(1).max(64) }))
      .output(suggestionRestoredSchema),
  },
  aisles: {
    reorder: base
      .meta({ module: "lists", permission: "lists.aisle.manage", since: 53 })
      .route({ method: "PUT", path: householdRoute("/lists/aisles/order"), summary: "Reordena los pasillos del hogar; los no incluidos van al final" })
      .input(householdParams.extend(orderInputSchema.shape))
      .output(aislesReorderedSchema),
    upsert: base
      .meta({ module: "lists", permission: "lists.aisle.manage", since: 53 })
      .errors({ INVALID_AISLE: ITEM_INPUT_ERRORS.INVALID_AISLE, AISLE_LIMIT_REACHED: unprocessable("El hogar ha alcanzado el máximo de pasillos propios") })
      .route({ method: "PUT", path: householdRoute("/lists/aisles/{key}"), summary: "Cambia un pasillo, o crea uno propio con la clave `c_<cuid2>` que pone el cliente" })
      .input(aisleParams.extend(aisleUpsertInputSchema.shape))
      .output(aisleSchema),
    delete: base
      .meta({ module: "lists", permission: "lists.aisle.manage", since: 53 })
      .errors({ INVALID_AISLE: ITEM_INPUT_ERRORS.INVALID_AISLE })
      .route({ method: "DELETE", path: householdRoute("/lists/aisles/{key}"), summary: "Borra un pasillo propio; sus elementos se ven en «Sin pasillo»" })
      .input(aisleParams)
      .output(aisleDeletedSchema),
    list: base
      .meta({ module: "lists", permission: "lists.list.read", since: 17 })
      .route({ method: "GET", path: householdRoute("/lists/aisles"), summary: "Vocabulario de pasillos del hogar, en su orden" })
      .input(householdParams)
      .output(pageOf(aisleSchema)),
  },
};

export type ListsContract = typeof listsContract;
