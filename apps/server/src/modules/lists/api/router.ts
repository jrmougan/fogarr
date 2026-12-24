import { api } from "@/core/http";
import { clearChecked, createItem, deleteItem, reorderItems, resetList, setItemChecked, updateItem } from "../server/items.service";
import { deleteAisle, listAisles, reorderAisles, upsertAisle } from "../server/aisles.service";
import { hideSuggestion, suggestItems } from "../server/history.service";
import { createSection, deleteSection, reorderSections, updateSection } from "../server/sections.service";
import { archiveList, createList, deleteList, getListSnapshot, listLists, reorderLists, restoreList, updateList } from "../server/lists.service";

// Implementación del contrato del módulo. Un manejador no contiene lógica: llama a un
// servicio. Si falta un procedimiento del contrato, este fichero no compila.
export const listsRouter = api.lists.router({
  lists: {
    list: api.lists.lists.list.handler(({ input, context }) => listLists(context.ctx, input)),
    create: api.lists.lists.create.handler(({ input, context }) => createList(context.ctx, input)),
    reorder: api.lists.lists.reorder.handler(({ input, context }) => reorderLists(context.ctx, input)),
    get: api.lists.lists.get.handler(({ input, context }) => getListSnapshot(context.ctx, input)),
    update: api.lists.lists.update.handler(({ input, context }) => updateList(context.ctx, input)),
    delete: api.lists.lists.delete.handler(({ input, context }) => deleteList(context.ctx, input)),
    archive: api.lists.lists.archive.handler(({ input, context }) => archiveList(context.ctx, input)),
    restore: api.lists.lists.restore.handler(({ input, context }) => restoreList(context.ctx, input)),
    clearChecked: api.lists.lists.clearChecked.handler(({ input, context }) => clearChecked(context.ctx, input)),
    reset: api.lists.lists.reset.handler(({ input, context }) => resetList(context.ctx, input)),
  },
  items: {
    create: api.lists.items.create.handler(({ input, context }) => createItem(context.ctx, input)),
    update: api.lists.items.update.handler(({ input, context }) => updateItem(context.ctx, input)),
    delete: api.lists.items.delete.handler(({ input, context }) => deleteItem(context.ctx, input)),
    check: api.lists.items.check.handler(({ input, context }) => setItemChecked(context.ctx, input, true)),
    uncheck: api.lists.items.uncheck.handler(({ input, context }) => setItemChecked(context.ctx, input, false)),
    reorder: api.lists.items.reorder.handler(({ input, context }) => reorderItems(context.ctx, input)),
  },
  sections: {
    create: api.lists.sections.create.handler(({ input, context }) => createSection(context.ctx, input)),
    reorder: api.lists.sections.reorder.handler(({ input, context }) => reorderSections(context.ctx, input)),
    update: api.lists.sections.update.handler(({ input, context }) => updateSection(context.ctx, input)),
    delete: api.lists.sections.delete.handler(({ input, context }) => deleteSection(context.ctx, input)),
  },
  suggestions: {
    list: api.lists.suggestions.list.handler(({ input, context }) => suggestItems(context.ctx, input)),
    hide: api.lists.suggestions.hide.handler(({ input, context }) => hideSuggestion(context.ctx, input)),
  },
  aisles: {
    reorder: api.lists.aisles.reorder.handler(({ input, context }) => reorderAisles(context.ctx, input)),
    upsert: api.lists.aisles.upsert.handler(({ input, context }) => upsertAisle(context.ctx, input)),
    delete: api.lists.aisles.delete.handler(({ input, context }) => deleteAisle(context.ctx, input)),
    list: api.lists.aisles.list.handler(({ context }) => listAisles(context.ctx)),
  },
});
