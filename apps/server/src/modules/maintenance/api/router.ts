import { api } from "@/core/http";
import { createAsset, duplicateAsset, getAsset, listAssets, removeAsset, replaceAsset, retireAsset, updateAsset } from "../server/assets.service";
import { createChore, getChore, listChores, removeChore, updateChore } from "../server/chores.service";
import { createIntervention, getAssetHistory, getIntervention, listInterventions, removeIntervention, updateIntervention } from "../server/interventions.service";
import { getOverview } from "../server/overview.service";
import { archiveProperty, createProperty, getProperty, listProperties, removeProperty, setDefaultProperty, unarchiveProperty, updateProperty } from "../server/properties.service";
import { createRoom, removeRoom, reorderRooms, updateRoom } from "../server/rooms.service";
import { getSettings, setSettings } from "../server/settings.service";
import { addSuppliesToList } from "../server/supplies.service";
import { completeTask, skipTask } from "../server/task-occurrences.service";
import { createTask, getTask, listTasks, pauseTask, removeTask, rescheduleTask, resumeTask, updateTask } from "../server/tasks.service";
import { createTemplate, listTemplates, removeTemplate, updateTemplate } from "../server/templates.service";
import { createWarranty, getWarranty, removeWarranty, updateWarranty } from "../server/warranties.service";
import { addIssueComment, changeIssueStatus, createIssue, getIssue, listIssues, removeIssue, resolveIssue, updateIssue } from "../server/issues.service";
import { createContract, endContract, getContract, listContracts, removeContract, renewContract, reopenContract, updateContract } from "../server/contracts.service";
import { createBill, getBill, listBills, removeBill, updateBill } from "../server/bills.service";
import { getContactHistory } from "../server/contacts.service";
import { getCostReport } from "../server/reports.service";

// Implementación del contrato del módulo. Un manejador no contiene lógica: llama a un
// servicio. Si falta un procedimiento del contrato, este fichero no compila.
export const maintenanceRouter = api.maintenance.router({
  overview: {
    get: api.maintenance.overview.get.handler(({ input, context }) => getOverview(context.ctx, input, context.t)),
  },
  settings: {
    get: api.maintenance.settings.get.handler(({ context }) => getSettings(context.ctx)),
    set: api.maintenance.settings.set.handler(({ input, context }) => setSettings(context.ctx, input)),
  },
  properties: {
    list: api.maintenance.properties.list.handler(({ input, context }) => listProperties(context.ctx, input, context.t)),
    create: api.maintenance.properties.create.handler(({ input, context }) => createProperty(context.ctx, input, context.t)),
    get: api.maintenance.properties.get.handler(({ input, context }) => getProperty(context.ctx, input, context.t)),
    update: api.maintenance.properties.update.handler(({ input, context }) => updateProperty(context.ctx, input, context.t)),
    archive: api.maintenance.properties.archive.handler(({ input, context }) => archiveProperty(context.ctx, input, context.t)),
    unarchive: api.maintenance.properties.unarchive.handler(({ input, context }) => unarchiveProperty(context.ctx, input, context.t)),
    setDefault: api.maintenance.properties.setDefault.handler(({ input, context }) => setDefaultProperty(context.ctx, input, context.t)),
    remove: api.maintenance.properties.remove.handler(({ input, context }) => removeProperty(context.ctx, input, context.t)),
  },
  rooms: {
    create: api.maintenance.rooms.create.handler(({ input, context }) => createRoom(context.ctx, input, context.t)),
    reorder: api.maintenance.rooms.reorder.handler(({ input, context }) => reorderRooms(context.ctx, input, context.t)),
    update: api.maintenance.rooms.update.handler(({ input, context }) => updateRoom(context.ctx, input, context.t)),
    remove: api.maintenance.rooms.remove.handler(({ input, context }) => removeRoom(context.ctx, input, context.t)),
  },
  assets: {
    list: api.maintenance.assets.list.handler(({ input, context }) => listAssets(context.ctx, input, context.t)),
    create: api.maintenance.assets.create.handler(({ input, context }) => createAsset(context.ctx, input, context.t)),
    get: api.maintenance.assets.get.handler(({ input, context }) => getAsset(context.ctx, input, context.t)),
    update: api.maintenance.assets.update.handler(({ input, context }) => updateAsset(context.ctx, input, context.t)),
    retire: api.maintenance.assets.retire.handler(({ input, context }) => retireAsset(context.ctx, input, context.t)),
    replace: api.maintenance.assets.replace.handler(({ input, context }) => replaceAsset(context.ctx, input, context.t)),
    duplicate: api.maintenance.assets.duplicate.handler(({ input, context }) => duplicateAsset(context.ctx, input, context.t)),
    remove: api.maintenance.assets.remove.handler(({ input, context }) => removeAsset(context.ctx, input, context.t)),
    history: api.maintenance.assets.history.handler(({ input, context }) => getAssetHistory(context.ctx, input, context.t)),
  },
  warranties: {
    create: api.maintenance.warranties.create.handler(({ input, context }) => createWarranty(context.ctx, input, context.t)),
    get: api.maintenance.warranties.get.handler(({ input, context }) => getWarranty(context.ctx, input, context.t)),
    update: api.maintenance.warranties.update.handler(({ input, context }) => updateWarranty(context.ctx, input, context.t)),
    remove: api.maintenance.warranties.remove.handler(({ input, context }) => removeWarranty(context.ctx, input, context.t)),
  },
  tasks: {
    list: api.maintenance.tasks.list.handler(({ input, context }) => listTasks(context.ctx, input, context.t)),
    create: api.maintenance.tasks.create.handler(({ input, context }) => createTask(context.ctx, input, context.t)),
    get: api.maintenance.tasks.get.handler(({ input, context }) => getTask(context.ctx, input, context.t)),
    update: api.maintenance.tasks.update.handler(({ input, context }) => updateTask(context.ctx, input, context.t)),
    complete: api.maintenance.tasks.complete.handler(({ input, context }) => completeTask(context.ctx, input, context.t)),
    skip: api.maintenance.tasks.skip.handler(({ input, context }) => skipTask(context.ctx, input, context.t)),
    reschedule: api.maintenance.tasks.reschedule.handler(({ input, context }) => rescheduleTask(context.ctx, input, context.t)),
    pause: api.maintenance.tasks.pause.handler(({ input, context }) => pauseTask(context.ctx, input, context.t)),
    resume: api.maintenance.tasks.resume.handler(({ input, context }) => resumeTask(context.ctx, input, context.t)),
    addSuppliesToList: api.maintenance.tasks.addSuppliesToList.handler(({ input, context }) => addSuppliesToList(context.ctx, input, context.t)),
    remove: api.maintenance.tasks.remove.handler(({ input, context }) => removeTask(context.ctx, input, context.t)),
  },
  templates: {
    list: api.maintenance.templates.list.handler(({ input, context }) => listTemplates(context.ctx, input, context.t)),
    create: api.maintenance.templates.create.handler(({ input, context }) => createTemplate(context.ctx, input, context.t)),
    update: api.maintenance.templates.update.handler(({ input, context }) => updateTemplate(context.ctx, input, context.t)),
    remove: api.maintenance.templates.remove.handler(({ input, context }) => removeTemplate(context.ctx, input, context.t)),
  },
  chores: {
    list: api.maintenance.chores.list.handler(({ input, context }) => listChores(context.ctx, input, context.t)),
    create: api.maintenance.chores.create.handler(({ input, context }) => createChore(context.ctx, input, context.t)),
    get: api.maintenance.chores.get.handler(({ input, context }) => getChore(context.ctx, input, context.t)),
    update: api.maintenance.chores.update.handler(({ input, context }) => updateChore(context.ctx, input, context.t)),
    remove: api.maintenance.chores.remove.handler(({ input, context }) => removeChore(context.ctx, input, context.t)),
  },
  interventions: {
    list: api.maintenance.interventions.list.handler(({ input, context }) => listInterventions(context.ctx, input, context.t)),
    create: api.maintenance.interventions.create.handler(({ input, context }) => createIntervention(context.ctx, input, context.t)),
    get: api.maintenance.interventions.get.handler(({ input, context }) => getIntervention(context.ctx, input, context.t)),
    update: api.maintenance.interventions.update.handler(({ input, context }) => updateIntervention(context.ctx, input, context.t)),
    remove: api.maintenance.interventions.remove.handler(({ input, context }) => removeIntervention(context.ctx, input, context.t)),
  },
  issues: {
    list: api.maintenance.issues.list.handler(({ input, context }) => listIssues(context.ctx, input, context.t)),
    create: api.maintenance.issues.create.handler(({ input, context }) => createIssue(context.ctx, input, context.t)),
    get: api.maintenance.issues.get.handler(({ input, context }) => getIssue(context.ctx, input, context.t)),
    update: api.maintenance.issues.update.handler(({ input, context }) => updateIssue(context.ctx, input, context.t)),
    setStatus: api.maintenance.issues.setStatus.handler(({ input, context }) => changeIssueStatus(context.ctx, input, context.t)),
    resolve: api.maintenance.issues.resolve.handler(({ input, context }) => resolveIssue(context.ctx, input, context.t)),
    addComment: api.maintenance.issues.addComment.handler(({ input, context }) => addIssueComment(context.ctx, input, context.t)),
    remove: api.maintenance.issues.remove.handler(({ input, context }) => removeIssue(context.ctx, input, context.t)),
  },
  contracts: {
    list: api.maintenance.contracts.list.handler(({ input, context }) => listContracts(context.ctx, input, context.t)),
    create: api.maintenance.contracts.create.handler(({ input, context }) => createContract(context.ctx, input, context.t)),
    get: api.maintenance.contracts.get.handler(({ input, context }) => getContract(context.ctx, input, context.t)),
    update: api.maintenance.contracts.update.handler(({ input, context }) => updateContract(context.ctx, input, context.t)),
    renew: api.maintenance.contracts.renew.handler(({ input, context }) => renewContract(context.ctx, input, context.t)),
    end: api.maintenance.contracts.end.handler(({ input, context }) => endContract(context.ctx, input, context.t)),
    reopen: api.maintenance.contracts.reopen.handler(({ input, context }) => reopenContract(context.ctx, input, context.t)),
    remove: api.maintenance.contracts.remove.handler(({ input, context }) => removeContract(context.ctx, input, context.t)),
  },
  bills: {
    list: api.maintenance.bills.list.handler(({ input, context }) => listBills(context.ctx, input, context.t)),
    create: api.maintenance.bills.create.handler(({ input, context }) => createBill(context.ctx, input, context.t)),
    get: api.maintenance.bills.get.handler(({ input, context }) => getBill(context.ctx, input, context.t)),
    update: api.maintenance.bills.update.handler(({ input, context }) => updateBill(context.ctx, input, context.t)),
    remove: api.maintenance.bills.remove.handler(({ input, context }) => removeBill(context.ctx, input, context.t)),
  },
  contacts: {
    history: api.maintenance.contacts.history.handler(({ input, context }) => getContactHistory(context.ctx, input, context.t)),
  },
  reports: {
    costs: api.maintenance.reports.costs.handler(({ input, context }) => getCostReport(context.ctx, input, context.t)),
  },
});
