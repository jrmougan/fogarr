// Contrato de API del módulo «Listas» (oRPC, contract-first con rutas REST reales).
// Rutas bajo /api/v1/households/{householdId}/lists. Especificación: docs/spec/03-listas.md,
// apartado 5.2.
//
// Pendiente (v1): miembros de lista, plantillas, recurrencia, secciones, sugerencias y
// gestión de pasillos. Cada procedimiento declara `module`, `permission` y `since`; los
// encolables sin conexión, `offline: true` (solo los que dice la especificación: los de
// elementos y reordenar listas).
import { z } from "zod";
import { base, householdParams, householdRoute, pageOf, pageQuerySchema } from "@fogarr/core/contract";
import {
  aisleSchema,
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
} from "../domain/types";

const listParams = householdParams.extend({ listId: z.string().min(1).max(64) });
const itemParams = listParams.extend({ itemId: z.string().min(1).max(64) });

const unprocessable = (message: string) => ({ status: 422, message }) as const;

/** La lista no existe, es de otro hogar o NO ES VISIBLE para el miembro: mismo 404 (apartado 5.2). */
const LIST_NOT_FOUND = { status: 404, message: "Lista no encontrada" } as const;
const ITEM_NOT_FOUND = { status: 404, message: "Elemento no encontrado" } as const;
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
} as const;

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
      .errors({ LIST_LIMIT_REACHED })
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
      .errors({ LIST_NOT_FOUND, LIST_ARCHIVED, ...LIST_INPUT_ERRORS })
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
      .errors({ LIST_NOT_FOUND, ITEM_NOT_FOUND, LIST_ARCHIVED, NOTHING_TO_UPDATE: LIST_INPUT_ERRORS.NOTHING_TO_UPDATE, ...ITEM_INPUT_ERRORS })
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
  aisles: {
    list: base
      .meta({ module: "lists", permission: "lists.list.read", since: 17 })
      .route({ method: "GET", path: householdRoute("/lists/aisles"), summary: "Vocabulario de pasillos del hogar, en su orden" })
      .input(householdParams)
      .output(pageOf(aisleSchema)),
  },
};

export type ListsContract = typeof listsContract;
