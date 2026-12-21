import { z } from "zod";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { openEnum } from "@fogarr/core/lib/open-enum";
import { MAX_RECURRENCE_EVERY } from "./schedule";

// Esquemas de entrada y salida de «Mantenimiento» (docs/spec/06-mantenimiento.md, apartados 4 y
// 5). Los servicios devuelven ESTOS tipos, nunca filas: la API, las páginas y MCP ven el mismo
// modelo. Las entradas rechazan aquí lo que no tiene forma; lo que depende de otros datos (la
// vivienda existe, la estancia es suya…) lo comprueba el servicio. Los que llevan dentro un
// esquema del contrato del núcleo (coste, recordatorio) están en `contract/schemas.ts`.

// ---------------------------------------------------------------------------------------
// Enumerados (apartado 4.2). Los valores nuevos, siempre al final.

export const MAINTENANCE_PROPERTY_KINDS = ["MAIN_RESIDENCE", "SECOND_RESIDENCE", "RENTED_OUT", "ANNEX", "OTHER"] as const;
export type MaintenancePropertyKind = (typeof MAINTENANCE_PROPERTY_KINDS)[number];
export const MAINTENANCE_PROPERTY_TENURES = ["OWNED", "RENTED", "OTHER"] as const;
export type MaintenancePropertyTenure = (typeof MAINTENANCE_PROPERTY_TENURES)[number];
export const MAINTENANCE_ASSET_KINDS = ["APPLIANCE", "INSTALLATION", "ELECTRONICS", "FURNITURE", "STRUCTURE", "OTHER"] as const;
export type MaintenanceAssetKind = (typeof MAINTENANCE_ASSET_KINDS)[number];
export const MAINTENANCE_ASSET_STATUSES = ["IN_USE", "STORED", "BROKEN", "RETIRED"] as const;
export type MaintenanceAssetStatus = (typeof MAINTENANCE_ASSET_STATUSES)[number];
export const MAINTENANCE_WARRANTY_KINDS = ["LEGAL", "MANUFACTURER", "EXTENDED", "INSTALLER"] as const;
export type MaintenanceWarrantyKind = (typeof MAINTENANCE_WARRANTY_KINDS)[number];
/** Calculado (`domain/warranty.ts`), no se guarda. */
export const WARRANTY_STATUSES = ["NONE", "ACTIVE", "EXPIRING", "EXPIRED"] as const;
export type WarrantyStatus = (typeof WARRANTY_STATUSES)[number];
export const MAINTENANCE_RECURRENCE_UNITS = ["DAY", "WEEK", "MONTH", "YEAR"] as const;
export type MaintenanceRecurrenceUnit = (typeof MAINTENANCE_RECURRENCE_UNITS)[number];
export const MAINTENANCE_RECURRENCE_ANCHORS = ["DUE", "COMPLETION"] as const;
export type MaintenanceRecurrenceAnchor = (typeof MAINTENANCE_RECURRENCE_ANCHORS)[number];
export const MAINTENANCE_TASK_STATUSES = ["ACTIVE", "PAUSED", "DONE", "ARCHIVED"] as const;
export type MaintenanceTaskStatus = (typeof MAINTENANCE_TASK_STATUSES)[number];
export const MAINTENANCE_ASSIGNEE_MODES = ["ANYONE", "FIXED", "ROTATION"] as const;
export type MaintenanceAssigneeMode = (typeof MAINTENANCE_ASSIGNEE_MODES)[number];
export const MAINTENANCE_PRIORITIES = ["LOW", "NORMAL", "HIGH"] as const;
export type MaintenancePriority = (typeof MAINTENANCE_PRIORITIES)[number];
export const MAINTENANCE_INTERVENTION_KINDS = ["TASK_COMPLETION", "REPAIR", "INSPECTION", "INSTALLATION", "REPLACEMENT", "IMPROVEMENT", "OTHER"] as const;
export type MaintenanceInterventionKind = (typeof MAINTENANCE_INTERVENTION_KINDS)[number];

// ---------------------------------------------------------------------------------------
// Límites

export const MAX_CHECKLIST_STEPS = 30;
export const MAX_SUPPLIES = 10;
export const MAX_SPECS = 30;
export const MAX_ATTACHMENTS = 20;
export const MAX_TASK_ASSIGNEES = 50;
export const MAX_SCHEDULED_TEMPLATES = 10;
/** «Vence pronto» de la pantalla de inicio enseña como mucho tantas entradas por bloque (RF-MAN-49 a). */
export const OVERVIEW_BLOCK_SIZE = 5;

// ---------------------------------------------------------------------------------------
// Piezas

export const idSchema = z.string().min(1).max(64);
const NUL = String.fromCharCode(0);
const clean = (value: string) => !value.includes(NUL);
export const text = (max: number) => z.string().trim().min(1).max(max).refine(clean, "Carácter no válido");
/** Texto opcional que se puede vaciar con `null`. */
export const optionalText = (max: number) => text(max).nullable().optional();
export const plainDateSchema = z.string().refine((value) => isPlainDate(value) && value >= "1900-01-01" && value <= "2199-12-31", "Fecha no válida (YYYY-MM-DD, de 1900 a 2199)") as unknown as z.ZodType<PlainDate, PlainDate>;
const cents = z.number().int().min(0).max(2_147_483_647);
const queryBoolean = z.union([z.boolean(), z.enum(["true", "false"])]).transform((value) => value === true || value === "true");
const httpUrl = z
  .url({ protocol: /^https?$/ })
  .max(2_000)
  .refine(clean, "Carácter no válido");
const attachmentIds = z.array(idSchema).max(MAX_ATTACHMENTS).optional();
export const leadTimes = z.array(z.number().int().min(0).max(527_040).multipleOf(1_440)).max(5);

export const taskRecurrenceSchema = z.object({
  unit: z.enum(MAINTENANCE_RECURRENCE_UNITS),
  every: z.number().int().min(1).max(MAX_RECURRENCE_EVERY),
  /** `DUE`: calendario fijo. `COMPLETION`: desde el día en que se hizo. */
  anchor: z.enum(MAINTENANCE_RECURRENCE_ANCHORS),
});
export type TaskRecurrence = z.infer<typeof taskRecurrenceSchema>;
const taskRecurrenceOutputSchema = z.object({ unit: openEnum(MAINTENANCE_RECURRENCE_UNITS), every: z.number().int(), anchor: openEnum(MAINTENANCE_RECURRENCE_ANCHORS) });

export const checklistStepSchema = z.object({ id: z.string(), text: z.string() });
export type ChecklistStep = z.infer<typeof checklistStepSchema>;
/** Sin `id`, un paso nuevo: lo pone el servidor. Con el suyo, el mismo paso editado. */
const checklistInput = z.array(z.object({ id: z.string().min(1).max(32).optional(), text: text(200) })).max(MAX_CHECKLIST_STEPS);
const suppliesInput = z.array(text(120)).max(MAX_SUPPLIES);
export const assetSpecSchema = z.object({ label: text(60), value: text(200) });
export type AssetSpec = z.infer<typeof assetSpecSchema>;

/** Contacto enlazado: nunca se copia, se lee de la agenda. `null` sin `core.contact.read`. */
export const contactRefSchema = z.object({ id: z.string(), name: z.string(), kinds: z.array(z.string()), phone: z.string().nullable(), archived: z.boolean() });
export type ContactRef = z.infer<typeof contactRefSchema>;

/** Coste de una operación: pasa tal cual a `costs.recordCost`. */
export const costInputSchema = z.object({
  amountCents: cents,
  /** Por defecto, el día del trabajo. */
  date: plainDateSchema.optional(),
  paidByMemberId: idSchema.optional(),
  createExpense: z.boolean().optional(),
});
export type CostInput = z.infer<typeof costInputSchema>;

/** Resultado de un borrado. */
export const deletedSchema = z.object({ id: z.string(), deleted: z.literal(true) });
export type Deleted = z.infer<typeof deletedSchema>;

// ---------------------------------------------------------------------------------------
// Viviendas y estancias

/** Estancia de una vivienda (RF-MAN-03). */
export const roomSchema = z.object({
  id: z.string(),
  propertyId: z.string(),
  name: z.string(),
  kindKey: z.string().nullable(),
  /** Tipo ya traducido: lo pinta un cliente que no conoce la clave. */
  kindName: z.string().nullable(),
  floor: z.number().int().nullable(),
  sortOrder: z.number().int(),
  /** Elementos sin retirar. */
  assetCount: z.number().int(),
});
export type Room = z.infer<typeof roomSchema>;

/** Vivienda del hogar. */
export const propertySchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: openEnum(MAINTENANCE_PROPERTY_KINDS),
  tenure: openEnum(MAINTENANCE_PROPERTY_TENURES),
  isDefault: z.boolean(),
  city: z.string().nullable(),
  sortOrder: z.number().int(),
  archivedAt: z.string().nullable(),
  /** @since 36 */
  addressLine: z.string().nullable(),
  /** @since 36 */
  postalCode: z.string().nullable(),
  /** @since 36 ISO 3166-1 alfa-2. */
  country: z.string().nullable(),
  /** @since 36 */
  cadastralRef: z.string().nullable(),
  /** @since 36 */
  builtYear: z.number().int().nullable(),
  /** @since 36 */
  surfaceM2: z.number().int().nullable(),
  /** @since 36 */
  notes: z.string().nullable(),
  /** @since 36 En orden. */
  rooms: z.array(roomSchema),
  /** @since 36 Elementos sin retirar. */
  assetCount: z.number().int(),
  /** @since 36 Tareas activas. */
  activeTaskCount: z.number().int(),
  /** @since 36 Sin elementos, tareas ni intervenciones: se puede borrar (RF-MAN-02 d). */
  isEmpty: z.boolean(),
});
export type Property = z.infer<typeof propertySchema>;

const propertyFields = {
  kind: z.enum(MAINTENANCE_PROPERTY_KINDS).optional(),
  tenure: z.enum(MAINTENANCE_PROPERTY_TENURES).optional(),
  addressLine: optionalText(200),
  postalCode: optionalText(20),
  city: optionalText(100),
  country: z.string().regex(/^[A-Z]{2}$/).nullable().optional(),
  cadastralRef: optionalText(40),
  builtYear: z.number().int().min(1000).max(2200).nullable().optional(),
  surfaceM2: z.number().int().min(1).max(1_000_000).nullable().optional(),
  notes: optionalText(2_000),
};
const roomFields = { kindKey: z.string().min(1).max(40).nullable().optional(), floor: z.number().int().min(-20).max(200).nullable().optional() };

export const propertyListInputSchema = z.object({ includeArchived: queryBoolean.optional() });
export const createPropertySchema = z.object({ name: text(80), ...propertyFields, rooms: z.array(z.object({ name: text(60), ...roomFields })).max(50).optional() });
export type CreatePropertyInput = z.infer<typeof createPropertySchema>;
export const updatePropertySchema = z.object({ name: text(80).optional(), ...propertyFields, sortOrder: z.number().int().min(0).max(1_000_000).optional() });
export type UpdatePropertyInput = z.infer<typeof updatePropertySchema>;
export const archivePropertySchema = z.object({
  /** Obligatoria al archivar la vivienda por defecto (RF-MAN-02 c). */
  newDefaultPropertyId: idSchema.optional(),
});
export const createRoomSchema = z.object({ name: text(60), ...roomFields });
export type CreateRoomInput = z.infer<typeof createRoomSchema>;
export const updateRoomSchema = z.object({ name: text(60).optional(), ...roomFields });
export type UpdateRoomInput = z.infer<typeof updateRoomSchema>;
export const reorderRoomsSchema = z.object({ roomIds: z.array(idSchema).min(1).max(200) });

// ---------------------------------------------------------------------------------------
// Tareas (salidas: las usa también la ficha del elemento)

/** Una tarea en un listado (RF-MAN-26). */
export const taskSummarySchema = z.object({
  id: z.string(),
  propertyId: z.string(),
  propertyName: z.string(),
  assetId: z.string().nullable(),
  assetName: z.string().nullable(),
  roomId: z.string().nullable(),
  roomName: z.string().nullable(),
  title: z.string(),
  status: openEnum(MAINTENANCE_TASK_STATUSES),
  priority: openEnum(MAINTENANCE_PRIORITIES),
  recurrence: taskRecurrenceOutputSchema.nullable(),
  /** Fecha prevista de la ocurrencia actual; `null` en pausa o terminada. */
  nextDueDate: z.string().nullable(),
  overdue: z.boolean(),
  /** Ocurrencia que se ve: se envía al completar o saltar. */
  occurrenceSeq: z.number().int(),
  lastCompletedOn: z.string().nullable(),
  assigneeMode: openEnum(MAINTENANCE_ASSIGNEE_MODES),
  /** Los fijos o, por turnos, a quien le toca ahora. Vacío: cualquiera. */
  assigneeMemberIds: z.array(z.string()),
  /** Por turnos: quién va después. */
  nextAssigneeMemberId: z.string().nullable(),
  estimatedMinutes: z.number().int().nullable(),
  requiresProfessional: z.boolean(),
  /** Tiene pasos: al completar se abre la hoja (F-02). */
  hasChecklist: z.boolean(),
  hasSupplies: z.boolean(),
  /** ¿Puede este miembro completarla o saltarla ahora? */
  canComplete: z.boolean(),
});
export type TaskSummary = z.infer<typeof taskSummarySchema>;

// ---------------------------------------------------------------------------------------
// Intervenciones

/** Un trabajo hecho (RF-MAN-39). Los importes, solo con `maintenance.intervention.readCosts`. */
export const interventionSchema = z.object({
  id: z.string(),
  propertyId: z.string(),
  propertyName: z.string(),
  assetId: z.string().nullable(),
  assetName: z.string().nullable(),
  taskId: z.string().nullable(),
  taskTitle: z.string().nullable(),
  taskOccurrenceSeq: z.number().int().nullable(),
  kind: openEnum(MAINTENANCE_INTERVENTION_KINDS),
  title: z.string(),
  performedOn: z.string(),
  performedByMemberId: z.string().nullable(),
  contactId: z.string().nullable(),
  contact: contactRefSchema.nullable(),
  notes: z.string().nullable(),
  /** Pasos marcados, con el texto que tenían entonces. */
  checklistDone: z.array(checklistStepSchema),
  durationMinutes: z.number().int().nullable(),
  /** `null` sin coste o sin permiso para verlo. */
  costCents: z.number().int().nullable(),
  currency: z.string(),
  attachmentCount: z.number().int(),
  createdByMemberId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Intervention = z.infer<typeof interventionSchema>;

export const interventionListInputSchema = z.object({
  propertyId: idSchema.optional(),
  assetId: idSchema.optional(),
  taskId: idSchema.optional(),
  contactId: idSchema.optional(),
  kind: z.enum(MAINTENANCE_INTERVENTION_KINDS).optional(),
  from: plainDateSchema.optional(),
  to: plainDateSchema.optional(),
});
export type InterventionListInput = z.infer<typeof interventionListInputSchema>;
const interventionFields = {
  performedOn: plainDateSchema.optional(),
  performedByMemberId: idSchema.nullable().optional(),
  contactId: idSchema.nullable().optional(),
  notes: optionalText(4_000),
  durationMinutes: z.number().int().min(1).max(100_000).nullable().optional(),
};
export const createInterventionSchema = z.object({
  title: text(120),
  /** `TASK_COMPLETION` solo lo crea completar una tarea. */
  kind: z.enum(MAINTENANCE_INTERVENTION_KINDS).exclude(["TASK_COMPLETION"]).optional(),
  /** Sin ella, la del elemento o la vivienda por defecto. */
  propertyId: idSchema.optional(),
  assetId: idSchema.optional(),
  ...interventionFields,
  /** Factura (`invoice`) y fotos (`photo`), ya subidas. */
  invoiceAttachmentIds: attachmentIds,
  photoAttachmentIds: attachmentIds,
  cost: costInputSchema.optional(),
});
export type CreateInterventionInput = z.infer<typeof createInterventionSchema>;
export const updateInterventionSchema = z.object({
  title: text(120).optional(),
  kind: z.enum(MAINTENANCE_INTERVENTION_KINDS).exclude(["TASK_COMPLETION"]).optional(),
  ...interventionFields,
  invoiceAttachmentIds: attachmentIds,
  photoAttachmentIds: attachmentIds,
  /** `null` quita el coste (y su gasto, según `deleteExpense`). */
  cost: costInputSchema.nullable().optional(),
  deleteExpense: z.boolean().optional(),
});
export type UpdateInterventionInput = z.infer<typeof updateInterventionSchema>;
/** Va en el CUERPO del `DELETE`. Sin él, el gasto enlazado se borra con el trabajo. */
export const removeInterventionSchema = z.object({ deleteExpense: z.boolean().optional() });

// ---------------------------------------------------------------------------------------
// Tareas (fichas y entradas)

export const taskSchema = taskSummarySchema.extend({
  description: z.string().nullable(),
  checklist: z.array(checklistStepSchema),
  supplies: z.array(z.string()),
  templateKey: z.string().nullable(),
  /** Vacío: las del ajuste del módulo. */
  leadTimes: z.array(z.number().int()),
  /** Por turnos: los miembros, en orden. */
  rotationMemberIds: z.array(z.string()),
  contactId: z.string().nullable(),
  contact: contactRefSchema.nullable(),
  /** Próximas fechas, si cada una se hace en su día (como mucho 3). */
  upcomingDates: z.array(z.string()),
  /** Las 5 últimas veces que se hizo. */
  recentInterventions: z.array(interventionSchema),
  createdByMemberId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof taskSchema>;

/** `pending`: activas. `all`: todas menos las archivadas. */
export const TASK_LIST_STATUSES = ["ACTIVE", "PAUSED", "DONE", "ALL"] as const;
export const taskListInputSchema = z.object({
  propertyId: idSchema.optional(),
  assetId: idSchema.optional(),
  roomId: idSchema.optional(),
  /** `me`: las mías y las que no tienen asignado (RF-MAN-26 b). */
  assigneeMemberId: idSchema.optional(),
  /** Por defecto, `ACTIVE`. */
  status: z.enum(TASK_LIST_STATUSES).optional(),
  /** Previstas ese día o antes. */
  dueBefore: plainDateSchema.optional(),
});
export type TaskListInput = z.input<typeof taskListInputSchema>;

const taskFields = {
  assetId: idSchema.nullable().optional(),
  roomId: idSchema.nullable().optional(),
  description: optionalText(4_000),
  checklist: checklistInput.optional(),
  supplies: suppliesInput.optional(),
  /** `null`: puntual. */
  recurrence: taskRecurrenceSchema.nullable().optional(),
  leadTimes: leadTimes.optional(),
  assigneeMode: z.enum(MAINTENANCE_ASSIGNEE_MODES).optional(),
  /** Solo con `FIXED`; al menos uno. */
  assigneeMemberIds: z.array(idSchema).max(MAX_TASK_ASSIGNEES).optional(),
  /** Solo con `ROTATION` y una tarea periódica: miembros activos, en orden. El primero empieza. */
  rotationMemberIds: z.array(idSchema).max(MAX_TASK_ASSIGNEES).optional(),
  priority: z.enum(MAINTENANCE_PRIORITIES).optional(),
  estimatedMinutes: z.number().int().min(1).max(100_000).nullable().optional(),
  requiresProfessional: z.boolean().optional(),
  contactId: idSchema.nullable().optional(),
};
export const createTaskSchema = z.object({
  /** Opcional solo con `templateKey`. */
  title: text(120).optional(),
  /** Sin ella, la del elemento o la vivienda por defecto. */
  propertyId: idSchema.optional(),
  /** Copia los valores de la plantilla en lo que no se envíe (RF-MAN-23 c). */
  templateKey: z.string().min(1).max(80).optional(),
  /** Primera fecha. */
  dueDate: plainDateSchema,
  ...taskFields,
});
export type CreateTaskInput = z.infer<typeof createTaskSchema>;
/** Lo que no se envía no cambia. La fecha se cambia con `reschedule`. */
export const updateTaskSchema = z.object({ title: text(120).optional(), propertyId: idSchema.optional(), ...taskFields });
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;

export const completeTaskSchema = z.object({
  /** La ocurrencia que se vio: si ya se cerró, no se cierra otra (RF-MAN-20 c y f). */
  occurrenceSeq: z.number().int().min(0),
  /** Por defecto, hoy en la zona del hogar. */
  performedOn: plainDateSchema.optional(),
  /** Por defecto, quien la marca; `null` si la hizo un profesional. */
  performedByMemberId: idSchema.nullable().optional(),
  contactId: idSchema.optional(),
  notes: text(4_000).optional(),
  checklistDone: z.array(z.string().min(1).max(32)).max(MAX_CHECKLIST_STEPS).optional(),
  durationMinutes: z.number().int().min(1).max(100_000).optional(),
  invoiceAttachmentIds: attachmentIds,
  photoAttachmentIds: attachmentIds,
  cost: costInputSchema.optional(),
});
export type CompleteTaskInput = z.infer<typeof completeTaskSchema>;
/** `data` de 409 `OCCURRENCE_ALREADY_CLOSED`: qué pasó con la ocurrencia que se vio. */
export const occurrenceClosedDataSchema = z.object({
  outcome: openEnum(["COMPLETED", "SKIPPED"]),
  interventionId: z.string().nullable(),
  performedOn: z.string().nullable(),
  performedByMemberId: z.string().nullable(),
});
export const skipTaskSchema = z.object({ occurrenceSeq: z.number().int().min(0), reason: text(500).optional() });
export const rescheduleTaskSchema = z.object({ dueDate: plainDateSchema });

/** Consumibles ya confirmados en pantalla (RF-MAN-59). */
export const addSuppliesSchema = z.object({
  items: z.array(z.object({ text: text(120), quantity: text(40).optional(), listId: idSchema.optional() })).min(1).max(MAX_SUPPLIES),
});
export type AddSuppliesInput = z.infer<typeof addSuppliesSchema>;
export const addSuppliesOutputSchema = z.object({ items: z.array(z.object({ text: z.string(), href: z.string().nullable() })) });
export type AddSuppliesOutput = z.infer<typeof addSuppliesOutputSchema>;

// ---------------------------------------------------------------------------------------
// Elementos y garantías

export const warrantySchema = z.object({
  id: z.string(),
  assetId: z.string(),
  kind: openEnum(MAINTENANCE_WARRANTY_KINDS),
  startDate: z.string(),
  endDate: z.string(),
  status: openEnum(WARRANTY_STATUSES),
  contactId: z.string().nullable(),
  contact: contactRefSchema.nullable(),
  reference: z.string().nullable(),
  coverage: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Warranty = z.infer<typeof warrantySchema>;
export const createWarrantySchema = z.object({
  kind: z.enum(MAINTENANCE_WARRANTY_KINDS).optional(),
  startDate: plainDateSchema,
  endDate: plainDateSchema,
  contactId: idSchema.nullable().optional(),
  reference: optionalText(80),
  coverage: optionalText(1_000),
  /** Certificado (`document`), ya subido. */
  attachmentIds,
});
export type CreateWarrantyInput = z.infer<typeof createWarrantySchema>;
export const updateWarrantySchema = createWarrantySchema.partial();
export type UpdateWarrantyInput = z.infer<typeof updateWarrantySchema>;

/** Un elemento en el inventario (RF-MAN-09 a). */
export const assetSummarySchema = z.object({
  id: z.string(),
  propertyId: z.string(),
  propertyName: z.string(),
  roomId: z.string().nullable(),
  roomName: z.string().nullable(),
  kind: openEnum(MAINTENANCE_ASSET_KINDS),
  categoryKey: z.string(),
  /** Categoría ya traducida. */
  categoryName: z.string(),
  name: z.string(),
  brand: z.string().nullable(),
  model: z.string().nullable(),
  status: openEnum(MAINTENANCE_ASSET_STATUSES),
  /** `NONE`: sin insignia (RF-MAN-14 c). */
  warranty: z.object({ status: openEnum(WARRANTY_STATUSES), endDate: z.string().nullable() }),
  nextTask: z.object({ id: z.string(), title: z.string(), dueDate: z.string(), overdue: z.boolean() }).nullable(),
  /** La primera foto: su miniatura. */
  photoAttachmentId: z.string().nullable(),
});
export type AssetSummary = z.infer<typeof assetSummarySchema>;

export const assetCostsSchema = z.object({
  totalCents: z.number().int(),
  currency: z.string(),
  /** Del más reciente al más antiguo. */
  byYear: z.array(z.object({ year: z.number().int(), totalCents: z.number().int() })),
});

/** La ficha (RF-MAN-06). */
export const assetSchema = assetSummarySchema.extend({
  serialNumber: z.string().nullable(),
  purchaseDate: z.string().nullable(),
  /** `null` también sin `maintenance.intervention.readCosts`. No entra en los totales. */
  purchasePriceCents: z.number().int().nullable(),
  currency: z.string(),
  purchasedFrom: z.string().nullable(),
  contactId: z.string().nullable(),
  contact: contactRefSchema.nullable(),
  installedOn: z.string().nullable(),
  expectedLifeYears: z.number().int().nullable(),
  manualUrl: z.string().nullable(),
  specs: z.array(z.object({ label: z.string(), value: z.string() })),
  retiredOn: z.string().nullable(),
  retiredReason: z.string().nullable(),
  /** «Sustituye a» y «sustituido por» (RF-MAN-11 b). */
  replaces: z.object({ id: z.string(), name: z.string() }).nullable(),
  replacedBy: z.object({ id: z.string(), name: z.string() }).nullable(),
  notes: z.string().nullable(),
  warranties: z.array(warrantySchema),
  /** Activas y en pausa. */
  tasks: z.array(taskSummarySchema),
  /** Gastado en intervenciones; `null` sin permiso. */
  costs: assetCostsSchema.nullable(),
  /** Con intervenciones no se borra: se retira (RF-MAN-12 a). */
  hasHistory: z.boolean(),
  createdByMemberId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Asset = z.infer<typeof assetSchema>;

/** Sin `RETIRED`: los retirados solo salen pidiéndolos (RF-MAN-08 b). */
export const ASSET_SORTS = ["name", "room", "category"] as const;
export const assetListInputSchema = z.object({
  propertyId: idSchema.optional(),
  roomId: idSchema.optional(),
  categoryKey: z.string().min(1).max(40).optional(),
  status: z.enum(MAINTENANCE_ASSET_STATUSES).optional(),
  /** Nombre, marca, modelo o número de serie, sin tildes ni mayúsculas. */
  q: z.string().trim().max(100).optional(),
  /** Orden, para agrupar por estancia o por categoría entre páginas. Por defecto, el nombre. */
  sort: z.enum(ASSET_SORTS).optional(),
});
export type AssetListInput = z.input<typeof assetListInputSchema>;

const assetFields = {
  roomId: idSchema.nullable().optional(),
  categoryKey: z.string().min(1).max(40).optional(),
  /** Sin él, el de la categoría. */
  kind: z.enum(MAINTENANCE_ASSET_KINDS).optional(),
  brand: optionalText(80),
  model: optionalText(120),
  serialNumber: optionalText(120),
  purchaseDate: plainDateSchema.nullable().optional(),
  purchasePriceCents: cents.nullable().optional(),
  purchasedFrom: optionalText(120),
  contactId: idSchema.nullable().optional(),
  installedOn: plainDateSchema.nullable().optional(),
  expectedLifeYears: z.number().int().min(1).max(200).nullable().optional(),
  manualUrl: httpUrl.nullable().optional(),
  specs: z.array(assetSpecSchema).max(MAX_SPECS).optional(),
  notes: optionalText(4_000),
  photoAttachmentIds: attachmentIds,
  invoiceAttachmentIds: attachmentIds,
};
export const createAssetSchema = z.object({
  name: text(120),
  /** Sin ella, la vivienda por defecto. */
  propertyId: idSchema.optional(),
  ...assetFields,
  /** Garantía confirmada en el alta (la legal propuesta u otra). */
  warranty: createWarrantySchema.optional(),
  /** Tareas aceptadas desde plantilla, con su primera fecha (RF-MAN-24 b). */
  scheduledTemplates: z.array(z.object({ templateKey: z.string().min(1).max(80), dueDate: plainDateSchema })).max(MAX_SCHEDULED_TEMPLATES).optional(),
});
export type CreateAssetInput = z.infer<typeof createAssetSchema>;
/** Cambiar `propertyId` mueve el elemento con sus tareas (RF-MAN-10 a). `RETIRED` solo con `retire`. */
export const updateAssetSchema = z.object({
  name: text(120).optional(),
  propertyId: idSchema.optional(),
  status: z.enum(MAINTENANCE_ASSET_STATUSES).exclude(["RETIRED"]).optional(),
  ...assetFields,
});
export type UpdateAssetInput = z.infer<typeof updateAssetSchema>;
export const retireAssetSchema = z.object({ retiredOn: plainDateSchema, reason: text(500).optional() });
export const replaceAssetSchema = z.object({ ...retireAssetSchema.shape, newAsset: createAssetSchema, copyTasks: z.boolean() });
export type ReplaceAssetInput = z.infer<typeof replaceAssetSchema>;

/** Historial de un elemento (RF-MAN-40). Hoy, sus intervenciones; las incidencias se añaden con ellas. */
export const historyEntrySchema = z.object({ type: openEnum(["INTERVENTION"]), date: z.string(), intervention: interventionSchema.nullable() });
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

// ---------------------------------------------------------------------------------------
// Plantillas

export const templateSchema = z.object({
  id: z.string(),
  key: z.string(),
  isSystem: z.boolean(),
  /** Ya traducidos en las de sistema. */
  title: z.string(),
  description: z.string().nullable(),
  checklist: z.array(checklistStepSchema),
  supplies: z.array(z.string()),
  /** Vacío: tarea de vivienda. */
  assetCategoryKeys: z.array(z.string()),
  recurrence: taskRecurrenceOutputSchema.nullable(),
  suggestedMonth: z.number().int().nullable(),
  /** Primera fecha propuesta, contada desde hoy. */
  suggestedDueDate: z.string(),
  estimatedMinutes: z.number().int().nullable(),
  requiresProfessional: z.boolean(),
  icon: z.string().nullable(),
  sortOrder: z.number().int(),
});
export type Template = z.infer<typeof templateSchema>;
export const templateListInputSchema = z.object({
  /** Solo las que se sugieren para esa categoría (RF-MAN-24). */
  assetCategoryKey: z.string().min(1).max(40).optional(),
});
export type TemplateListInput = z.input<typeof templateListInputSchema>;
const templateFields = {
  description: optionalText(4_000),
  checklist: checklistInput.optional(),
  supplies: suppliesInput.optional(),
  assetCategoryKeys: z.array(z.string().min(1).max(40)).max(40).optional(),
  recurrence: taskRecurrenceSchema.nullable().optional(),
  suggestedMonth: z.number().int().min(1).max(12).nullable().optional(),
  estimatedMinutes: z.number().int().min(1).max(100_000).nullable().optional(),
  requiresProfessional: z.boolean().optional(),
};
/** De cero (`title`), de una tarea (`fromTaskId`) o copiando otra (`fromTemplateId`); lo enviado manda. */
export const createTemplateSchema = z.object({ title: text(120).optional(), fromTaskId: idSchema.optional(), fromTemplateId: idSchema.optional(), ...templateFields });
export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;
export const updateTemplateSchema = z.object({ title: text(120).optional(), ...templateFields });
export type UpdateTemplateInput = z.infer<typeof updateTemplateSchema>;

// ---------------------------------------------------------------------------------------
// Ajustes

/** Ajustes del módulo en el hogar (apartado 4.7). Antelaciones en minutos, días enteros. */
export const maintenanceSettingsSchema = z.object({
  taskLeadTimes: leadTimes,
  warrantyLeadTimes: leadTimes,
  /** 0: no se propone ninguna. */
  legalWarrantyMonths: z.number().int().min(0).max(240),
  warrantySoonDays: z.number().int().min(1).max(365),
});
export type MaintenanceSettings = z.infer<typeof maintenanceSettingsSchema>;
export const MAINTENANCE_DEFAULT_SETTINGS: MaintenanceSettings = { taskLeadTimes: [10_080, 1_440], warrantyLeadTimes: [43_200], legalWarrantyMonths: 36, warrantySoonDays: 30 };
export const updateSettingsSchema = maintenanceSettingsSchema.partial();

// ---------------------------------------------------------------------------------------
// Eventos (apartado 9.1). Ni nombres, ni números de serie, ni importes.

export const propertyEventSchema = z.object({ propertyId: z.string() });
export const assetCreatedEventSchema = z.object({ assetId: z.string(), propertyId: z.string(), categoryKey: z.string() });
export const assetEventSchema = z.object({ assetId: z.string() });
export const assetRetiredEventSchema = z.object({ assetId: z.string(), retiredOn: z.string(), replacedByAssetId: z.string().optional() });
export const warrantyRecordedEventSchema = z.object({ warrantyId: z.string(), assetId: z.string(), endDate: z.string() });
export const taskCreatedEventSchema = z.object({ taskId: z.string(), assetId: z.string().optional(), nextDueDate: z.string().optional() });
export const taskEventSchema = z.object({ taskId: z.string() });
export const taskCompletedEventSchema = z.object({
  taskId: z.string(),
  interventionId: z.string(),
  performedOn: z.string(),
  performedByMemberId: z.string().optional(),
  nextDueDate: z.string().optional(),
});
export const taskSkippedEventSchema = z.object({ taskId: z.string(), occurrenceSeq: z.number().int(), nextDueDate: z.string().optional() });
export const interventionRecordedEventSchema = z.object({
  interventionId: z.string(),
  kind: z.string(),
  assetId: z.string().optional(),
  taskId: z.string().optional(),
  contactId: z.string().optional(),
  performedOn: z.string(),
});
export const interventionEventSchema = z.object({ interventionId: z.string() });
export const choreEventSchema = z.object({ choreId: z.string() });
