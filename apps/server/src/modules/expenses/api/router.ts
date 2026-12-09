import { api } from "@/core/http";
import { getBalances } from "../server/balances.service";
import { createCategory, duplicateCategory, listCategories, removeCategory, reorderCategories, updateCategory } from "../server/categories.service";
import { createExpense, getExpense, listExpenses, removeExpense, updateExpense } from "../server/expenses.service";
import { getMemberProfile, getSettings, listMemberProfiles, setMemberProfile, setSettings } from "../server/settings.service";
import { createTag, listTags, removeTag, updateTag } from "../server/tags.service";

// Implementación del contrato del módulo. Un manejador no contiene lógica: llama a un
// servicio. Si falta un procedimiento del contrato, este fichero no compila.
export const expensesRouter = api.expenses.router({
  expenses: {
    list: api.expenses.expenses.list.handler(({ input, context }) => listExpenses(context.ctx, input, context.t)),
    create: api.expenses.expenses.create.handler(({ input, context }) => createExpense(context.ctx, input, context.t)),
    get: api.expenses.expenses.get.handler(({ input, context }) => getExpense(context.ctx, input, context.t)),
    update: api.expenses.expenses.update.handler(({ input, context }) => updateExpense(context.ctx, input, context.t)),
    remove: api.expenses.expenses.remove.handler(({ input, context }) => removeExpense(context.ctx, input)),
  },
  balances: {
    get: api.expenses.balances.get.handler(({ context }) => getBalances(context.ctx)),
  },
  categories: {
    list: api.expenses.categories.list.handler(({ context }) => listCategories(context.ctx, context.t)),
    create: api.expenses.categories.create.handler(({ input, context }) => createCategory(context.ctx, input, context.t)),
    update: api.expenses.categories.update.handler(({ input, context }) => updateCategory(context.ctx, input, context.t)),
    reorder: api.expenses.categories.reorder.handler(({ input, context }) => reorderCategories(context.ctx, input, context.t)),
    duplicate: api.expenses.categories.duplicate.handler(({ input, context }) => duplicateCategory(context.ctx, input, context.t)),
    remove: api.expenses.categories.remove.handler(({ input, context }) => removeCategory(context.ctx, input, context.t)),
  },
  tags: {
    list: api.expenses.tags.list.handler(({ context }) => listTags(context.ctx)),
    create: api.expenses.tags.create.handler(({ input, context }) => createTag(context.ctx, input)),
    update: api.expenses.tags.update.handler(({ input, context }) => updateTag(context.ctx, input)),
    remove: api.expenses.tags.remove.handler(({ input, context }) => removeTag(context.ctx, input)),
  },
  memberProfiles: {
    list: api.expenses.memberProfiles.list.handler(({ context }) => listMemberProfiles(context.ctx)),
    get: api.expenses.memberProfiles.get.handler(({ input, context }) => getMemberProfile(context.ctx, input)),
    set: api.expenses.memberProfiles.set.handler(({ input, context }) => setMemberProfile(context.ctx, input)),
  },
  settings: {
    get: api.expenses.settings.get.handler(({ context }) => getSettings(context.ctx)),
    set: api.expenses.settings.set.handler(({ input, context }) => setSettings(context.ctx, input)),
  },
});
