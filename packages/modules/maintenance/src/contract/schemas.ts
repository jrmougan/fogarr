import { z } from "zod";
import { COST_NOT_LINKED_REASONS, costSchema, pageOf, reminderCreateInputSchema, reminderRecurrenceSchema, reminderRotationInputSchema, reminderSchema } from "@fogarr/core/contract";
import { openEnum } from "@fogarr/core/lib/open-enum";
import { idSchema, interventionSchema, MAX_TASK_ASSIGNEES, optionalText, plainDateSchema, taskSummarySchema, text } from "../domain/types";

// Esquemas de «Mantenimiento» que llevan dentro uno del contrato del núcleo: `domain/` no puede
// importarlo. El resto está en `domain/types.ts`.

/** Una intervención con su coste completo (`<CostBadge>`). */
export const interventionDetailSchema = interventionSchema.extend({ cost: costSchema.nullable() });
export type InterventionDetail = z.infer<typeof interventionDetailSchema>;

/** Con el total del filtro completo, no de la página. */
export const interventionListOutputSchema = pageOf(interventionSchema).extend({ totalCostCents: z.number().int().nullable(), currency: z.string() });
export type InterventionList = z.infer<typeof interventionListOutputSchema>;

/**
 * Sin el coste completo: esta respuesta se guarda 30 días para repetirla (`offline: true`) y el
 * importe ya va en `intervention.costCents`. `expenseNotCreated`: por qué el coste no pasó a Gastos.
 */
export const completeTaskOutputSchema = z.object({ intervention: interventionSchema, task: taskSummarySchema, expenseNotCreated: openEnum(COST_NOT_LINKED_REASONS).nullable() });
export type CompleteTaskOutput = z.infer<typeof completeTaskOutputSchema>;

// ---------------------------------------------------------------------------------------
// Tareas del hogar (RF-MAN-61 a RF-MAN-65): rutinas del núcleo

/** Una tarea del hogar: su serie de recordatorios. Se marca y se omite con `core.reminders.*`. */
export const choreSchema = z.object({
  id: z.string(),
  /** La ocurrencia pendiente, tal como la sirve el núcleo (título, turno, días, asignados). */
  reminder: reminderSchema,
  lastCompletedOn: z.string().nullable(),
  lastCompletedByMemberId: z.string().nullable(),
  canUpdate: z.boolean(),
});
export type Chore = z.infer<typeof choreSchema>;
const choreFields = {
  notes: optionalText(2_000),
  /** Exactamente uno: un día o un instante (con hora). */
  dueDate: plainDateSchema.optional(),
  dueAt: z.iso.datetime({ offset: true }).optional(),
  leadTimes: reminderCreateInputSchema.shape.leadTimes,
  assigneeMemberIds: z.array(idSchema).max(MAX_TASK_ASSIGNEES).optional(),
  /** `SKIP`: si nadie la hace antes de la siguiente, se omite sola. Por defecto, `SKIP`. */
  missedPolicy: z.enum(["KEEP", "SKIP"]).optional(),
  /** En la agenda y en «Próximamente». Por defecto, no. */
  showInCalendar: z.boolean().optional(),
};
export const createChoreSchema = z.object({ title: text(120), recurrence: reminderRecurrenceSchema, rotation: reminderRotationInputSchema.optional(), ...choreFields });
export type CreateChoreInput = z.infer<typeof createChoreSchema>;
/** Lo que no se envía no cambia; `rotation: null` quita los turnos. */
export const updateChoreSchema = z.object({
  title: text(120).optional(),
  recurrence: reminderRecurrenceSchema.optional(),
  rotation: reminderRotationInputSchema.nullable().optional(),
  ...choreFields,
});
export type UpdateChoreInput = z.infer<typeof updateChoreSchema>;

// ---------------------------------------------------------------------------------------
// Inicio

const block = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), total: z.number().int() });
/** Pantalla de inicio (RF-MAN-49): cada bloque, como mucho 5 entradas. */
export const overviewSchema = z.object({
  overdueTasks: block(taskSummarySchema),
  /** Próximos 30 días. */
  upcomingTasks: block(taskSummarySchema),
  /** Tareas del hogar de hoy o atrasadas. */
  chores: block(choreSchema),
  /** Garantías que terminan dentro de los días del ajuste, de elementos sin retirar. */
  expiringWarranties: block(z.object({ id: z.string(), assetId: z.string(), assetName: z.string(), endDate: z.string() })),
  counts: z.object({ properties: z.number().int(), assets: z.number().int(), tasks: z.number().int() }),
});
export type Overview = z.infer<typeof overviewSchema>;
