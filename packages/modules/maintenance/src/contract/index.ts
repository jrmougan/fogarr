// Contrato de API del módulo «Mantenimiento» (oRPC, contract-first con rutas REST reales).
// Rutas bajo /api/v1/households/{householdId}/maintenance. Especificación:
// docs/spec/06-mantenimiento.md, apartado 5.1.
import { z } from "zod";
import { base, householdParams, householdRoute, pageOf, pageQuerySchema } from "@fogarr/core/contract";
import { COST_LOCKED_ERRORS } from "@fogarr/core/kernel";
import {
  addIssueCommentSchema,
  addSuppliesOutputSchema,
  addSuppliesSchema,
  archivePropertySchema,
  assetListInputSchema,
  assetSchema,
  assetSummarySchema,
  billSchema,
  completeTaskSchema,
  contactHistorySchema,
  contractListInputSchema,
  contractSchema,
  contractSummarySchema,
  costReportInputSchema,
  costReportSchema,
  createAssetSchema,
  createBillSchema,
  createContractSchema,
  createInterventionSchema,
  createIssueSchema,
  createPropertySchema,
  createRoomSchema,
  createTaskSchema,
  createTemplateSchema,
  createWarrantySchema,
  deletedSchema,
  endContractSchema,
  historyEntrySchema,
  idSchema,
  interventionListInputSchema,
  issueCommentSchema,
  issueListInputSchema,
  issueSchema,
  issueSummarySchema,
  maintenanceSettingsSchema,
  occurrenceClosedDataSchema,
  propertyListInputSchema,
  propertySchema,
  removeBillSchema,
  removeInterventionSchema,
  renewContractSchema,
  reorderRoomsSchema,
  replaceAssetSchema,
  rescheduleTaskSchema,
  resolveIssueSchema,
  retireAssetSchema,
  roomSchema,
  setIssueStatusSchema,
  skipTaskSchema,
  taskListInputSchema,
  taskSchema,
  taskSummarySchema,
  templateListInputSchema,
  templateSchema,
  updateAssetSchema,
  updateBillSchema,
  updateContractSchema,
  updateInterventionSchema,
  updateIssueSchema,
  updatePropertySchema,
  updateRoomSchema,
  updateSettingsSchema,
  updateTaskSchema,
  updateTemplateSchema,
  updateWarrantySchema,
  warrantySchema,
} from "../domain/types";
import { billDetailSchema, choreSchema, completeTaskOutputSchema, createChoreSchema, interventionDetailSchema, interventionListOutputSchema, overviewSchema, resolveIssueOutputSchema, updateChoreSchema } from "./schemas";

export * from "./schemas";

const propertyParams = householdParams.extend({ propertyId: idSchema });
const roomParams = householdParams.extend({ roomId: idSchema });
const assetParams = householdParams.extend({ assetId: idSchema });
const warrantyParams = householdParams.extend({ warrantyId: idSchema });
const taskParams = householdParams.extend({ taskId: idSchema });
const templateParams = householdParams.extend({ templateId: idSchema });
const choreParams = householdParams.extend({ choreId: idSchema });
const interventionParams = householdParams.extend({ interventionId: idSchema });

const issueParams = householdParams.extend({ issueId: idSchema });
const contractParams = householdParams.extend({ contractId: idSchema });
const billParams = householdParams.extend({ billId: idSchema });

const conflict = (message: string) => ({ status: 409, message }) as const;
const PROPERTY_NOT_EMPTY = conflict("La vivienda tiene datos: archívala en lugar de borrarla");
const PROPERTY_ARCHIVED = conflict("La vivienda está archivada");
/** Falta elegir otra vivienda por defecto (al archivarla) o es la única. */
const DEFAULT_PROPERTY_REQUIRED = conflict("El hogar necesita una vivienda por defecto: elige otra antes");
const ROOM_NAME_TAKEN = conflict("Ya hay una estancia con ese nombre en la vivienda");
const ASSET_HAS_HISTORY = conflict("El elemento tiene historial: retíralo en lugar de borrarlo");
const ASSET_RETIRED = conflict("El elemento está retirado");
const TASK_NOT_ACTIVE = conflict("La tarea no está activa");
const TASK_ALREADY_ACTIVE = conflict("La tarea ya está activa");
/** Otra persona cerró antes la ocurrencia que se vio, o se cerró con otros datos (RF-MAN-20 f). */
const OCCURRENCE_ALREADY_CLOSED = { status: 409, message: "Esa ocurrencia ya se cerró", data: occurrenceClosedDataSchema } as const;
const LISTS_UNAVAILABLE = conflict("Listas no está disponible en este hogar");
const INVALID_ISSUE_TRANSITION = conflict("La incidencia no puede pasar a ese estado");
const CONTRACT_ENDED = conflict("El contrato está dado de baja");
/** Otra persona lo renovó, o cambió su fecha, desde que se vio. */
const CONTRACT_RENEWAL_CHANGED = conflict("La fecha de renovación ha cambiado: vuelve a mirarla");
const CONTRACT_WITHOUT_RENEWAL = conflict("El contrato no tiene fecha de renovación");
const CHORE_LIMIT_REACHED = { status: 422, message: "El hogar ha alcanzado el máximo de tareas del hogar" } as const;
const SYSTEM_TEMPLATE_READ_ONLY = { status: 403, message: "Las plantillas de sistema no se cambian: duplícala" } as const;

export const maintenanceContract = {
  overview: {
    get: base
      .meta({ module: "maintenance", permission: "maintenance.task.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/overview"), summary: "Resumen de la pantalla de inicio" })
      .input(householdParams.extend({ propertyId: idSchema.optional() }))
      .output(overviewSchema),
  },
  settings: {
    get: base
      .meta({ module: "maintenance", permission: "maintenance.task.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/settings"), summary: "Ajustes de Mantenimiento en este hogar" })
      .input(householdParams)
      .output(maintenanceSettingsSchema),
    set: base
      .meta({ module: "maintenance", permission: "maintenance.property.update", since: 36 })
      .route({ method: "PUT", path: householdRoute("/maintenance/settings"), summary: "Cambia los ajustes enviados; los avisos futuros usan los nuevos" })
      .input(householdParams.extend(updateSettingsSchema.shape))
      .output(maintenanceSettingsSchema),
  },
  properties: {
    list: base
      .meta({ module: "maintenance", permission: "maintenance.property.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/maintenance/properties"), summary: "Viviendas del hogar" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(propertyListInputSchema.shape))
      .output(pageOf(propertySchema)),
    create: base
      .meta({ module: "maintenance", permission: "maintenance.property.create", since: 36 })
      .errors({ ROOM_NAME_TAKEN })
      .route({ method: "POST", path: householdRoute("/maintenance/properties"), successStatus: 201, summary: "Crea una vivienda, con sus estancias" })
      .input(householdParams.extend(createPropertySchema.shape))
      .output(propertySchema),
    get: base
      .meta({ module: "maintenance", permission: "maintenance.property.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/properties/{propertyId}"), summary: "Una vivienda con sus estancias" })
      .input(propertyParams)
      .output(propertySchema),
    update: base
      .meta({ module: "maintenance", permission: "maintenance.property.update", since: 36 })
      .route({ method: "PATCH", path: householdRoute("/maintenance/properties/{propertyId}"), summary: "Cambia los campos enviados de una vivienda" })
      .input(propertyParams.extend(updatePropertySchema.shape))
      .output(propertySchema),
    archive: base
      .meta({ module: "maintenance", permission: "maintenance.property.update", since: 36 })
      .errors({ DEFAULT_PROPERTY_REQUIRED })
      .route({ method: "POST", path: householdRoute("/maintenance/properties/{propertyId}/archive"), summary: "Archiva una vivienda y cancela sus recordatorios" })
      .input(propertyParams.extend(archivePropertySchema.shape))
      .output(propertySchema),
    unarchive: base
      .meta({ module: "maintenance", permission: "maintenance.property.update", since: 36 })
      .route({ method: "POST", path: householdRoute("/maintenance/properties/{propertyId}/unarchive"), summary: "Recupera una vivienda y sus recordatorios" })
      .input(propertyParams)
      .output(propertySchema),
    setDefault: base
      .meta({ module: "maintenance", permission: "maintenance.property.update", since: 36 })
      .errors({ PROPERTY_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/maintenance/properties/{propertyId}/set-default"), summary: "La hace la vivienda por defecto" })
      .input(propertyParams)
      .output(propertySchema),
    remove: base
      .meta({ module: "maintenance", permission: "maintenance.property.delete", since: 36 })
      .errors({ PROPERTY_NOT_EMPTY, DEFAULT_PROPERTY_REQUIRED })
      .route({ method: "DELETE", path: householdRoute("/maintenance/properties/{propertyId}"), summary: "Borra una vivienda vacía" })
      .input(propertyParams)
      .output(deletedSchema),
  },
  rooms: {
    create: base
      .meta({ module: "maintenance", permission: "maintenance.property.update", since: 36 })
      .errors({ ROOM_NAME_TAKEN })
      .route({ method: "POST", path: householdRoute("/maintenance/properties/{propertyId}/rooms"), successStatus: 201, summary: "Añade una estancia" })
      .input(propertyParams.extend(createRoomSchema.shape))
      .output(roomSchema),
    reorder: base
      .meta({ module: "maintenance", permission: "maintenance.property.update", since: 36 })
      .route({ method: "PUT", path: householdRoute("/maintenance/properties/{propertyId}/rooms/order"), summary: "Reordena las estancias; las no incluidas van al final" })
      .input(propertyParams.extend(reorderRoomsSchema.shape))
      .output(z.object({ items: z.array(roomSchema) })),
    update: base
      .meta({ module: "maintenance", permission: "maintenance.property.update", since: 36 })
      .errors({ ROOM_NAME_TAKEN })
      .route({ method: "PATCH", path: householdRoute("/maintenance/rooms/{roomId}"), summary: "Cambia una estancia" })
      .input(roomParams.extend(updateRoomSchema.shape))
      .output(roomSchema),
    remove: base
      .meta({ module: "maintenance", permission: "maintenance.property.update", since: 36 })
      .route({ method: "DELETE", path: householdRoute("/maintenance/rooms/{roomId}"), summary: "Borra una estancia; sus elementos quedan sin estancia" })
      .input(roomParams)
      .output(deletedSchema),
  },
  assets: {
    list: base
      .meta({ module: "maintenance", permission: "maintenance.asset.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/assets"), summary: "Inventario, con garantía y próxima tarea" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(assetListInputSchema.shape))
      .output(pageOf(assetSummarySchema)),
    create: base
      .meta({ module: "maintenance", permission: "maintenance.asset.create", since: 36 })
      .errors({ PROPERTY_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/maintenance/assets"), successStatus: 201, summary: "Da de alta un elemento, con su garantía y sus tareas desde plantilla" })
      .input(householdParams.extend(createAssetSchema.shape))
      .output(assetSchema),
    get: base
      .meta({ module: "maintenance", permission: "maintenance.asset.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/assets/{assetId}"), summary: "Ficha de un elemento" })
      .input(assetParams)
      .output(assetSchema),
    update: base
      .meta({ module: "maintenance", permission: "maintenance.asset.update", since: 36 })
      .errors({ PROPERTY_ARCHIVED, ASSET_RETIRED })
      .route({ method: "PATCH", path: householdRoute("/maintenance/assets/{assetId}"), summary: "Cambia los campos enviados de un elemento; también lo mueve" })
      .input(assetParams.extend(updateAssetSchema.shape))
      .output(assetSchema),
    retire: base
      .meta({ module: "maintenance", permission: "maintenance.asset.update", since: 36 })
      .errors({ ASSET_RETIRED })
      .route({ method: "POST", path: householdRoute("/maintenance/assets/{assetId}/retire"), summary: "Retira un elemento: pausa sus tareas y conserva su historial" })
      .input(assetParams.extend(retireAssetSchema.shape))
      .output(assetSchema),
    replace: base
      .meta({ module: "maintenance", permission: "maintenance.asset.create", since: 36 })
      .errors({ ASSET_RETIRED, PROPERTY_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/maintenance/assets/{assetId}/replace"), successStatus: 201, summary: "Retira un elemento y da de alta su sustituto" })
      .input(assetParams.extend(replaceAssetSchema.shape))
      .output(assetSchema),
    duplicate: base
      .meta({ module: "maintenance", permission: "maintenance.asset.create", since: 36 })
      .errors({ PROPERTY_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/maintenance/assets/{assetId}/duplicate"), successStatus: 201, summary: "Copia la ficha sin número de serie, adjuntos, garantías ni historial" })
      .input(assetParams)
      .output(assetSchema),
    remove: base
      .meta({ module: "maintenance", permission: "maintenance.asset.delete", since: 36 })
      .errors({ ASSET_HAS_HISTORY })
      .route({ method: "DELETE", path: householdRoute("/maintenance/assets/{assetId}"), summary: "Borra un elemento sin historial" })
      .input(assetParams)
      .output(deletedSchema),
    history: base
      .meta({ module: "maintenance", permission: "maintenance.asset.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/assets/{assetId}/history"), summary: "Historial de un elemento, de lo último a lo más antiguo" })
      .input(assetParams.extend(pageQuerySchema.shape))
      .output(pageOf(historyEntrySchema)),
  },
  warranties: {
    create: base
      .meta({ module: "maintenance", permission: "maintenance.asset.update", since: 36 })
      .errors({ ASSET_RETIRED, PROPERTY_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/maintenance/assets/{assetId}/warranties"), successStatus: 201, summary: "Añade una garantía" })
      .input(assetParams.extend(createWarrantySchema.shape))
      .output(warrantySchema),
    get: base
      .meta({ module: "maintenance", permission: "maintenance.asset.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/warranties/{warrantyId}"), summary: "Una garantía, con su elemento" })
      .input(warrantyParams)
      .output(warrantySchema),
    update: base
      .meta({ module: "maintenance", permission: "maintenance.asset.update", since: 36 })
      .route({ method: "PATCH", path: householdRoute("/maintenance/warranties/{warrantyId}"), summary: "Cambia una garantía" })
      .input(warrantyParams.extend(updateWarrantySchema.shape))
      .output(warrantySchema),
    remove: base
      .meta({ module: "maintenance", permission: "maintenance.asset.update", since: 36 })
      .route({ method: "DELETE", path: householdRoute("/maintenance/warranties/{warrantyId}"), summary: "Borra una garantía" })
      .input(warrantyParams)
      .output(deletedSchema),
  },
  tasks: {
    list: base
      .meta({ module: "maintenance", permission: "maintenance.task.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/tasks"), summary: "Tareas de mantenimiento, por fecha prevista" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(taskListInputSchema.shape))
      .output(pageOf(taskSummarySchema)),
    create: base
      .meta({ module: "maintenance", permission: "maintenance.task.create", since: 36 })
      .errors({ PROPERTY_ARCHIVED, ASSET_RETIRED })
      .route({ method: "POST", path: householdRoute("/maintenance/tasks"), successStatus: 201, summary: "Crea una tarea, en blanco o desde plantilla" })
      .input(householdParams.extend(createTaskSchema.shape))
      .output(taskSchema),
    get: base
      .meta({ module: "maintenance", permission: "maintenance.task.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/tasks/{taskId}"), summary: "Una tarea, con sus próximas fechas y sus últimas veces" })
      .input(taskParams)
      .output(taskSchema),
    update: base
      .meta({ module: "maintenance", permission: "maintenance.task.update", since: 36 })
      .errors({ PROPERTY_ARCHIVED, ASSET_RETIRED })
      .route({ method: "PATCH", path: householdRoute("/maintenance/tasks/{taskId}"), summary: "Cambia los campos enviados de una tarea" })
      .input(taskParams.extend(updateTaskSchema.shape))
      .output(taskSchema),
    complete: base
      .meta({ module: "maintenance", permission: "maintenance.task.complete", since: 36, offline: true })
      .errors({ TASK_NOT_ACTIVE, OCCURRENCE_ALREADY_CLOSED })
      .route({ method: "POST", path: householdRoute("/maintenance/tasks/{taskId}/complete"), summary: "Completa la ocurrencia que se vio: deja la intervención y programa la siguiente" })
      .input(taskParams.extend(completeTaskSchema.shape))
      .output(completeTaskOutputSchema),
    skip: base
      .meta({ module: "maintenance", permission: "maintenance.task.complete", since: 36 })
      .errors({ TASK_NOT_ACTIVE, OCCURRENCE_ALREADY_CLOSED })
      .route({ method: "POST", path: householdRoute("/maintenance/tasks/{taskId}/skip"), summary: "Salta la ocurrencia que se vio" })
      .input(taskParams.extend(skipTaskSchema.shape))
      .output(taskSchema),
    reschedule: base
      .meta({ module: "maintenance", permission: "maintenance.task.update", since: 36 })
      .errors({ TASK_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/maintenance/tasks/{taskId}/reschedule"), summary: "Cambia la fecha de la ocurrencia actual sin mover la serie" })
      .input(taskParams.extend(rescheduleTaskSchema.shape))
      .output(taskSchema),
    pause: base
      .meta({ module: "maintenance", permission: "maintenance.task.update", since: 36 })
      .errors({ TASK_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/maintenance/tasks/{taskId}/pause"), summary: "Pausa una tarea y cancela su recordatorio" })
      .input(taskParams)
      .output(taskSchema),
    resume: base
      .meta({ module: "maintenance", permission: "maintenance.task.update", since: 36 })
      .errors({ TASK_ALREADY_ACTIVE, ASSET_RETIRED, PROPERTY_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/maintenance/tasks/{taskId}/resume"), summary: "Reanuda una tarea con una fecha nueva" })
      .input(taskParams.extend(rescheduleTaskSchema.shape))
      .output(taskSchema),
    addSuppliesToList: base
      .meta({ module: "maintenance", permission: "maintenance.task.complete", since: 36, offline: true })
      .errors({ LISTS_UNAVAILABLE })
      .route({ method: "POST", path: householdRoute("/maintenance/tasks/{taskId}/supplies/add-to-list"), summary: "Añade a Listas los consumibles confirmados" })
      .input(taskParams.extend(addSuppliesSchema.shape))
      .output(addSuppliesOutputSchema),
    remove: base
      .meta({ module: "maintenance", permission: "maintenance.task.delete", since: 36 })
      .route({ method: "DELETE", path: householdRoute("/maintenance/tasks/{taskId}"), summary: "Borra una tarea; sus intervenciones se conservan" })
      .input(taskParams)
      .output(deletedSchema),
  },
  templates: {
    list: base
      .meta({ module: "maintenance", permission: "maintenance.task.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/templates"), summary: "Plantillas de sistema y del hogar" })
      .input(householdParams.extend(templateListInputSchema.shape))
      .output(pageOf(templateSchema)),
    create: base
      .meta({ module: "maintenance", permission: "maintenance.template.manage", since: 36 })
      .route({ method: "POST", path: householdRoute("/maintenance/templates"), successStatus: 201, summary: "Crea una plantilla del hogar, de cero o copiando una tarea u otra plantilla" })
      .input(householdParams.extend(createTemplateSchema.shape))
      .output(templateSchema),
    update: base
      .meta({ module: "maintenance", permission: "maintenance.template.manage", since: 36 })
      .errors({ SYSTEM_TEMPLATE_READ_ONLY })
      .route({ method: "PATCH", path: householdRoute("/maintenance/templates/{templateId}"), summary: "Cambia una plantilla del hogar" })
      .input(templateParams.extend(updateTemplateSchema.shape))
      .output(templateSchema),
    remove: base
      .meta({ module: "maintenance", permission: "maintenance.template.manage", since: 36 })
      .errors({ SYSTEM_TEMPLATE_READ_ONLY })
      .route({ method: "DELETE", path: householdRoute("/maintenance/templates/{templateId}"), summary: "Borra una plantilla del hogar" })
      .input(templateParams)
      .output(deletedSchema),
  },
  chores: {
    list: base
      .meta({ module: "maintenance", permission: "maintenance.task.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/chores"), summary: "Tareas del hogar, por vencimiento" })
      .input(householdParams)
      .output(pageOf(choreSchema)),
    create: base
      .meta({ module: "maintenance", permission: "maintenance.chore.manage", since: 36 })
      .errors({ CHORE_LIMIT_REACHED })
      .route({ method: "POST", path: householdRoute("/maintenance/chores"), successStatus: 201, summary: "Crea una tarea del hogar que se repite" })
      .input(householdParams.extend(createChoreSchema.shape))
      .output(choreSchema),
    get: base
      .meta({ module: "maintenance", permission: "maintenance.task.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/chores/{choreId}"), summary: "Una tarea del hogar" })
      .input(choreParams)
      .output(choreSchema),
    update: base
      .meta({ module: "maintenance", permission: "maintenance.chore.manage", since: 36 })
      .route({ method: "PATCH", path: householdRoute("/maintenance/chores/{choreId}"), summary: "Cambia una tarea del hogar" })
      .input(choreParams.extend(updateChoreSchema.shape))
      .output(choreSchema),
    remove: base
      .meta({ module: "maintenance", permission: "maintenance.chore.manage", since: 36 })
      .route({ method: "DELETE", path: householdRoute("/maintenance/chores/{choreId}"), summary: "Deja de repetir una tarea del hogar; lo ya hecho se conserva" })
      .input(choreParams)
      .output(deletedSchema),
  },
  interventions: {
    list: base
      .meta({ module: "maintenance", permission: "maintenance.intervention.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/interventions"), summary: "Trabajos hechos, de lo último a lo más antiguo, con su total" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(interventionListInputSchema.shape))
      .output(interventionListOutputSchema),
    create: base
      .meta({ module: "maintenance", permission: "maintenance.intervention.create", since: 36 })
      .errors({ PROPERTY_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/maintenance/interventions"), successStatus: 201, summary: "Registra un trabajo hecho" })
      .input(householdParams.extend(createInterventionSchema.shape))
      .output(interventionDetailSchema),
    get: base
      .meta({ module: "maintenance", permission: "maintenance.intervention.read", since: 36 })
      .route({ method: "GET", path: householdRoute("/maintenance/interventions/{interventionId}"), summary: "Un trabajo hecho, con su coste" })
      .input(interventionParams)
      .output(interventionDetailSchema),
    update: base
      .meta({ module: "maintenance", permission: "maintenance.intervention.update", since: 36 })
      .errors({ ...COST_LOCKED_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/maintenance/interventions/{interventionId}"), summary: "Cambia un trabajo hecho" })
      .input(interventionParams.extend(updateInterventionSchema.shape))
      .output(interventionDetailSchema),
    remove: base
      .meta({ module: "maintenance", permission: "maintenance.intervention.delete", since: 36 })
      .errors({ ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/maintenance/interventions/{interventionId}"), summary: "Borra un trabajo hecho y su coste" })
      .input(interventionParams.extend(removeInterventionSchema.shape))
      .output(deletedSchema),
  },
  issues: {
    list: base
      .meta({ module: "maintenance", permission: "maintenance.issue.read", since: 37 })
      .route({ method: "GET", path: householdRoute("/maintenance/issues"), summary: "Incidencias: las pendientes por gravedad; las cerradas, de lo último a lo más antiguo" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(issueListInputSchema.shape))
      .output(pageOf(issueSummarySchema)),
    create: base
      .meta({ module: "maintenance", permission: "maintenance.issue.create", since: 37, offline: true })
      .errors({ PROPERTY_ARCHIVED, ASSET_RETIRED })
      .route({ method: "POST", path: householdRoute("/maintenance/issues"), successStatus: 201, summary: "Abre una incidencia (acepta un id de cliente)" })
      .input(householdParams.extend(createIssueSchema.shape))
      .output(issueSchema),
    get: base
      .meta({ module: "maintenance", permission: "maintenance.issue.read", since: 37 })
      .route({ method: "GET", path: householdRoute("/maintenance/issues/{issueId}"), summary: "Una incidencia con sus comentarios y sus trabajos" })
      .input(issueParams)
      .output(issueSchema),
    update: base
      .meta({ module: "maintenance", permission: "maintenance.issue.updateOwn", since: 37 })
      .errors({ PROPERTY_ARCHIVED, ASSET_RETIRED })
      .route({ method: "PATCH", path: householdRoute("/maintenance/issues/{issueId}"), summary: "Cambia los campos enviados de una incidencia; una propia sin cerrar, también sin permiso para las demás" })
      .input(issueParams.extend(updateIssueSchema.shape))
      .output(issueSchema),
    setStatus: base
      .meta({ module: "maintenance", permission: "maintenance.issue.updateOwn", since: 37 })
      .errors({ INVALID_ISSUE_TRANSITION })
      .route({ method: "POST", path: householdRoute("/maintenance/issues/{issueId}/status"), summary: "Cambia el estado o reabre una incidencia; quien solo gestiona las suyas, únicamente descartarlas" })
      .input(issueParams.extend(setIssueStatusSchema.shape))
      .output(issueSchema),
    resolve: base
      .meta({ module: "maintenance", permission: "maintenance.issue.update", since: 37 })
      .errors({ INVALID_ISSUE_TRANSITION })
      .route({ method: "POST", path: householdRoute("/maintenance/issues/{issueId}/resolve"), summary: "Resuelve una incidencia y, si se indica, registra su trabajo con su coste" })
      .input(issueParams.extend(resolveIssueSchema.shape))
      .output(resolveIssueOutputSchema),
    addComment: base
      .meta({ module: "maintenance", permission: "maintenance.issue.create", since: 37 })
      .route({ method: "POST", path: householdRoute("/maintenance/issues/{issueId}/comments"), successStatus: 201, summary: "Añade un comentario" })
      .input(issueParams.extend(addIssueCommentSchema.shape))
      .output(issueCommentSchema),
    remove: base
      .meta({ module: "maintenance", permission: "maintenance.issue.delete", since: 37 })
      .route({ method: "DELETE", path: householdRoute("/maintenance/issues/{issueId}"), summary: "Borra una incidencia con sus comentarios; sus trabajos se conservan" })
      .input(issueParams)
      .output(deletedSchema),
  },
  contracts: {
    list: base
      .meta({ module: "maintenance", permission: "maintenance.contract.read", since: 37 })
      .route({ method: "GET", path: householdRoute("/maintenance/contracts"), summary: "Contratos, por próxima renovación" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(contractListInputSchema.shape))
      .output(pageOf(contractSummarySchema)),
    create: base
      .meta({ module: "maintenance", permission: "maintenance.contract.create", since: 37 })
      .errors({ PROPERTY_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/maintenance/contracts"), successStatus: 201, summary: "Guarda un contrato" })
      .input(householdParams.extend(createContractSchema.shape))
      .output(contractSchema),
    get: base
      .meta({ module: "maintenance", permission: "maintenance.contract.read", since: 37 })
      .route({ method: "GET", path: householdRoute("/maintenance/contracts/{contractId}"), summary: "Un contrato con sus últimos recibos y su coste por año" })
      .input(contractParams)
      .output(contractSchema),
    update: base
      .meta({ module: "maintenance", permission: "maintenance.contract.update", since: 37 })
      .errors({ PROPERTY_ARCHIVED })
      .route({ method: "PATCH", path: householdRoute("/maintenance/contracts/{contractId}"), summary: "Cambia los campos enviados de un contrato" })
      .input(contractParams.extend(updateContractSchema.shape))
      .output(contractSchema),
    renew: base
      .meta({ module: "maintenance", permission: "maintenance.contract.update", since: 37 })
      .errors({ CONTRACT_ENDED, CONTRACT_RENEWAL_CHANGED, CONTRACT_WITHOUT_RENEWAL })
      .route({ method: "POST", path: householdRoute("/maintenance/contracts/{contractId}/renew"), summary: "Adelanta la renovación un periodo o hasta la fecha indicada" })
      .input(contractParams.extend(renewContractSchema.shape))
      .output(contractSchema),
    end: base
      .meta({ module: "maintenance", permission: "maintenance.contract.update", since: 37 })
      .errors({ CONTRACT_ENDED })
      .route({ method: "POST", path: householdRoute("/maintenance/contracts/{contractId}/end"), summary: "Da de baja un contrato y cancela sus avisos" })
      .input(contractParams.extend(endContractSchema.shape))
      .output(contractSchema),
    reopen: base
      .meta({ module: "maintenance", permission: "maintenance.contract.update", since: 37 })
      .route({ method: "POST", path: householdRoute("/maintenance/contracts/{contractId}/reopen"), summary: "Deshace una baja y recupera sus avisos" })
      .input(contractParams)
      .output(contractSchema),
    remove: base
      .meta({ module: "maintenance", permission: "maintenance.contract.delete", since: 37 })
      .errors({ ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/maintenance/contracts/{contractId}"), summary: "Borra un contrato con sus recibos y costes; los gastos enlazados, salvo que se conserven" })
      .input(contractParams.extend(removeBillSchema.shape))
      .output(deletedSchema),
  },
  bills: {
    list: base
      .meta({ module: "maintenance", permission: "maintenance.contract.read", since: 37 })
      .route({ method: "GET", path: householdRoute("/maintenance/contracts/{contractId}/bills"), summary: "Recibos de un contrato, de lo último a lo más antiguo" })
      .input(contractParams.extend(pageQuerySchema.shape))
      .output(pageOf(billSchema)),
    create: base
      .meta({ module: "maintenance", permission: "maintenance.contract.update", since: 37 })
      .route({ method: "POST", path: householdRoute("/maintenance/contracts/{contractId}/bills"), successStatus: 201, summary: "Registra un recibo" })
      .input(contractParams.extend(createBillSchema.shape))
      .output(billDetailSchema),
    get: base
      .meta({ module: "maintenance", permission: "maintenance.contract.read", since: 37 })
      .route({ method: "GET", path: householdRoute("/maintenance/bills/{billId}"), summary: "Un recibo, con su contrato y su coste" })
      .input(billParams)
      .output(billDetailSchema),
    update: base
      .meta({ module: "maintenance", permission: "maintenance.contract.update", since: 37 })
      .errors({ ...COST_LOCKED_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/maintenance/bills/{billId}"), summary: "Cambia un recibo" })
      .input(billParams.extend(updateBillSchema.shape))
      .output(billDetailSchema),
    remove: base
      .meta({ module: "maintenance", permission: "maintenance.contract.update", since: 37 })
      .errors({ ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/maintenance/bills/{billId}"), summary: "Borra un recibo y su coste" })
      .input(billParams.extend(removeBillSchema.shape))
      .output(deletedSchema),
  },
  contacts: {
    history: base
      .meta({ module: "maintenance", permission: "maintenance.intervention.read", since: 37 })
      .route({ method: "GET", path: householdRoute("/maintenance/contacts/{contactId}/history"), summary: "Trabajos, incidencias y contratos con un contacto de la agenda, y lo pagado" })
      .input(householdParams.extend({ contactId: idSchema }).extend(pageQuerySchema.shape))
      .output(contactHistorySchema),
  },
  reports: {
    costs: base
      .meta({ module: "maintenance", permission: "maintenance.intervention.readCosts", since: 37 })
      .route({ method: "GET", path: householdRoute("/maintenance/reports/costs"), summary: "Costes de trabajos y recibos por elemento, categoría, año o vivienda" })
      .input(householdParams.extend(costReportInputSchema.shape))
      .output(costReportSchema),
  },
};

export type MaintenanceContract = typeof maintenanceContract;
