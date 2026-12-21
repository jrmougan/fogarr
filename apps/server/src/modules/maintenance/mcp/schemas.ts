import { z } from "zod";
import { reminderRecurrenceSchema, reminderRotationInputSchema } from "@fogarr/core/contract";
import { createChoreSchema } from "@fogarr/module-maintenance/contract";
import { ASSET_CATEGORY_KEYS } from "@fogarr/module-maintenance/domain/catalogs";
import {
  costInputSchema,
  createAssetSchema,
  createInterventionSchema,
  createIssueSchema,
  createTaskSchema,
  createWarrantySchema,
  completeTaskSchema,
  assetSpecSchema,
  idSchema,
  plainDateSchema,
  taskRecurrenceSchema,
} from "@fogarr/module-maintenance/domain/types";

// Entradas de las herramientas MCP de Mantenimiento (docs/spec/06-mantenimiento.md, apartado 5.4):
// los esquemas del dominio con cada campo descrito, solo con lo que un agente puede rellenar (sin
// fotos ni facturas) y sin claves desconocidas dentro de los objetos anidados.

const asset = createAssetSchema.shape;
const warranty = createWarrantySchema.shape;
const task = createTaskSchema.shape;
const complete = completeTaskSchema.shape;
const intervention = createInterventionSchema.shape;
const issue = createIssueSchema.shape;
const chore = createChoreSchema.shape;
const cost = costInputSchema.shape;
const taskRecurrence = taskRecurrenceSchema.shape;
const recurrence = reminderRecurrenceSchema.shape;
const rotation = reminderRotationInputSchema.shape;

const MEMBERS = "(core_get_household)";

export const propertyId = idSchema.describe("Vivienda: el propertyId que devuelven maintenance_list_assets o maintenance_list_tasks.");
export const assetId = idSchema.describe("Elemento (maintenance_list_assets).");
export const taskId = idSchema.describe("Tarea (maintenance_list_tasks).");

export const issueId = idSchema.describe("Incidencia (maintenance_list_issues).");

/** Coste de un trabajo: con Gastos activo crea el gasto enlazado. */
const costSchema = z
  .strictObject({
    amountCents: cost.amountCents.describe("Importe en céntimos ENTEROS: 95,00 € = 9500."),
    date: cost.date.describe("Fecha del pago, AAAA-MM-DD. Por defecto, la del trabajo."),
    paidByMemberId: cost.paidByMemberId.describe(`Quién lo ha pagado ${MEMBERS}. Por defecto, la persona en cuyo nombre actúas.`),
    createExpense: cost.createExpense.describe("false: no crear el gasto en Gastos. Por defecto se crea, con el reparto predeterminado del hogar."),
  })
  .optional()
  .describe("Lo que ha costado. Exige poder ver los costes.");

export const createTaskInput = z.object({
  title: task.title.describe("Qué hay que hacer, hasta 120 caracteres."),
  dueDate: task.dueDate.describe("Primera fecha, AAAA-MM-DD."),
  assetId: idSchema.optional().describe("Elemento al que se le hace (maintenance_list_assets)."),
  propertyId: propertyId.optional().describe("Vivienda. Sin ella, la del elemento o la vivienda por defecto."),
  description: task.description.describe("Detalles, hasta 4000 caracteres."),
  recurrence: z
    .strictObject({
      unit: taskRecurrence.unit.describe("DAY, WEEK, MONTH o YEAR."),
      every: taskRecurrence.every.describe("Cada cuántas unidades."),
      anchor: taskRecurrence.anchor.describe("DUE: en fechas fijas («cada octubre»). COMPLETION: contando desde el día en que se hizo."),
    })
    .optional()
    .describe("Para que se repita. Sin ella, es puntual."),
  assigneeMemberIds: z.array(idSchema).min(1).max(50).optional().describe(`Miembros fijos que se encargan ${MEMBERS}. Sin ellos, cualquiera.`),
  priority: task.priority.describe("LOW, NORMAL (por defecto) o HIGH."),
  requiresProfessional: task.requiresProfessional.describe("true: la tiene que hacer un profesional."),
  contactId: idSchema.optional().describe("Profesional de la agenda (core_find_contact)."),
});

export const completeTaskInput = z.object({
  taskId,
  occurrenceSeq: complete.occurrenceSeq.describe("El occurrenceSeq de la tarea tal como la has leído: evita cerrar la vez siguiente si alguien la ha hecho entretanto."),
  performedOn: complete.performedOn.describe("Día en que se hizo, AAAA-MM-DD; no puede ser futuro. Por defecto, hoy en la zona horaria del hogar."),
  performedByMemberId: complete.performedByMemberId.describe(`Quién la hizo ${MEMBERS}; null si la hizo un profesional. Por defecto, la persona en cuyo nombre actúas.`),
  contactId: complete.contactId.describe("Profesional que la hizo (core_find_contact)."),
  notes: complete.notes.describe("Notas, hasta 4000 caracteres."),
  durationMinutes: complete.durationMinutes.describe("Cuánto se tardó, en minutos."),
  cost: costSchema,
});

export const createAssetInput = z.object({
  name: asset.name.describe("Nombre, hasta 120 caracteres: «Caldera», «Lavadora»."),
  categoryKey: z
    .enum(ASSET_CATEGORY_KEYS as [string, ...string[]])
    .optional()
    .describe("Categoría. Por defecto, other."),
  propertyId: propertyId.optional().describe("Vivienda. Por defecto, la vivienda por defecto del hogar."),
  brand: asset.brand.describe("Marca."),
  model: asset.model.describe("Modelo."),
  serialNumber: asset.serialNumber.describe("Número de serie."),
  purchaseDate: asset.purchaseDate.describe("Fecha de compra, AAAA-MM-DD."),
  purchasePriceCents: asset.purchasePriceCents.describe("Precio de compra en céntimos ENTEROS. Es solo un dato de la ficha: no crea ningún gasto."),
  purchasedFrom: asset.purchasedFrom.describe("Tienda."),
  installedOn: asset.installedOn.describe("Fecha de instalación, AAAA-MM-DD."),
  specs: z.array(z.strictObject(assetSpecSchema.shape)).max(30).optional().describe("Características: { label: «Tamaño del filtro», value: «60×20» }."),
  notes: asset.notes.describe("Notas."),
  warranty: z
    .strictObject({
      kind: warranty.kind.describe("LEGAL (por defecto), MANUFACTURER, EXTENDED o INSTALLER."),
      startDate: warranty.startDate.describe("Desde, AAAA-MM-DD."),
      endDate: warranty.endDate.describe("Hasta, AAAA-MM-DD."),
    })
    .optional()
    .describe("Garantía. fogarr avisa antes de que termine."),
});

export const recordInterventionInput = z.object({
  title: intervention.title.describe("Qué se ha hecho, hasta 120 caracteres: «Cambio del vaso de expansión»."),
  kind: intervention.kind.describe("REPAIR (reparación), INSPECTION (revisión), INSTALLATION, REPLACEMENT (sustitución), IMPROVEMENT (mejora) u OTHER (por defecto)."),
  assetId: idSchema.optional().describe("Elemento (maintenance_list_assets)."),
  propertyId: propertyId.optional().describe("Vivienda. Sin ella, la del elemento o la vivienda por defecto."),
  issueId: issueId.optional().describe("Incidencia en la que se ha trabajado (maintenance_list_issues): hereda su vivienda y su elemento. No la resuelve."),
  performedOn: intervention.performedOn.describe("Día en que se hizo, AAAA-MM-DD; no puede ser futuro. Por defecto, hoy en la zona horaria del hogar."),
  performedByMemberId: intervention.performedByMemberId.describe(`Quién lo hizo ${MEMBERS}; null si fue un profesional. Por defecto, la persona en cuyo nombre actúas o, con contactId, nadie del hogar.`),
  contactId: idSchema.optional().describe("Profesional que lo hizo (core_find_contact)."),
  notes: intervention.notes.describe("Notas, hasta 4000 caracteres."),
  durationMinutes: intervention.durationMinutes.describe("Cuánto se tardó, en minutos."),
  cost: costSchema,
});

export const reportIssueInput = z.object({
  title: issue.title.describe("Qué falla, hasta 120 caracteres: «Gotera en el baño»."),
  description: issue.description.describe("Detalles, hasta 4000 caracteres."),
  severity: issue.severity.describe("LOW (leve), NORMAL (por defecto), HIGH (grave) o URGENT. URGENT avisa al momento a todo el hogar: úsala solo si la persona lo dice."),
  assetId: idSchema.optional().describe("Elemento que falla (maintenance_list_assets)."),
  propertyId: propertyId.optional().describe("Vivienda. Sin ella, la del elemento o la vivienda por defecto."),
  isUnderWarranty: issue.isUnderWarranty.describe("true: lo cubre la garantía (maintenance_get_asset dice si sigue vigente)."),
  assignedToMemberId: idSchema.optional().describe(`Miembro que se encarga ${MEMBERS}; recibe un aviso.`),
  contactId: idSchema.optional().describe("Profesional de la agenda (core_find_contact)."),
  appointmentAt: z.iso.datetime({ offset: true }).optional().describe("Visita del profesional, ISO 8601 con desfase horario: 2027-01-15T10:30:00+01:00. fogarr avisa un día y dos horas antes. La zona del hogar: core_get_household."),
  estimatedCostCents: issue.estimatedCostCents.unwrap().unwrap().optional().describe("Presupuesto en céntimos ENTEROS: 95,00 € = 9500. No crea ningún gasto."),
});

export const createChoreInput = z.object({
  title: chore.title.describe("Qué hay que hacer, hasta 120 caracteres: «Sacar la basura»."),
  dueDate: plainDateSchema.optional().describe("Primera vez, AAAA-MM-DD. Indica dueDate o dueAt, nunca los dos."),
  dueAt: chore.dueAt.describe("Primera vez con hora, ISO 8601 con desfase horario: 2027-01-15T20:30:00+01:00. La zona del hogar: core_get_household."),
  recurrence: z
    .strictObject({
      unit: recurrence.unit.describe("DAY, WEEK, MONTH o YEAR."),
      every: recurrence.every.describe("Cada cuántas unidades."),
      anchor: recurrence.anchor.describe("DUE: en fechas fijas. COMPLETION: contando desde el día en que se hace."),
      weekdays: recurrence.weekdays.describe("Solo con WEEK: días de la semana, 1 = lunes … 7 = domingo."),
      until: recurrence.until.describe("Última fecha posible, incluida (AAAA-MM-DD). Sin ella, no termina."),
    })
    .describe("Cada cuánto se repite: obligatorio."),
  rotation: z
    .strictObject({
      mode: rotation.mode.describe("OCCURRENCE: cambia de persona cada vez que se hace. DAY o WEEK: cambia cada día o cada semana."),
      memberIds: rotation.memberIds.describe(`Miembros, en el orden del turno ${MEMBERS}. Empieza el primero.`),
      anchorDate: rotation.anchorDate.describe("Con DAY o WEEK, desde qué día cuenta (AAAA-MM-DD). Por defecto, la primera vez."),
    })
    .optional()
    .describe("Para hacerla por turnos. Incompatible con assigneeMemberIds."),
  assigneeMemberIds: chore.assigneeMemberIds.describe(`Miembros fijos que se encargan ${MEMBERS}. Sin ellos, cualquiera.`),
  missedPolicy: chore.missedPolicy.describe("SKIP (por defecto): si nadie la hace antes de la siguiente vez, se omite sola. KEEP: espera hasta que se haga."),
  showInCalendar: chore.showInCalendar.describe("true: sale también en la agenda del hogar. Por defecto, no."),
  notes: chore.notes.describe("Notas, hasta 2000 caracteres."),
});
