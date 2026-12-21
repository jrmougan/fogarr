import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { MAX_RECURRENCE_EVERY, taskBucket, TASK_BUCKETS } from "@fogarr/module-maintenance/domain/schedule";
import {
  MAINTENANCE_ASSIGNEE_MODES,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_RECURRENCE_UNITS,
  type CreateTaskInput,
  type CreateTemplateInput,
  type MaintenanceAssigneeMode,
  type MaintenancePriority,
  type MaintenanceRecurrenceAnchor,
  type MaintenanceRecurrenceUnit,
  type Task,
  type TaskRecurrence,
  type TaskSummary,
  type Template,
  type UpdateTaskInput,
} from "@fogarr/module-maintenance/domain/types";

// Formularios de una tarea de mantenimiento y de una plantilla: del borrador a la entrada de la API.

export interface RecurrenceDraft {
  /** Vacío: puntual. */
  unit: MaintenanceRecurrenceUnit | "";
  every: string;
  anchor: MaintenanceRecurrenceAnchor;
}
/** Un paso o un consumible en edición. */
export interface LineItem {
  /** Clave estable de la fila en pantalla (no se envía). */
  key: string;
  id?: string;
  text: string;
}

let nextKey = 0;
export const newLine = (text = "", id?: string): LineItem => ({ key: `line-${nextKey++}`, text, ...(id ? { id } : {}) });

export interface TaskDraft extends RecurrenceDraft {
  title: string;
  propertyId: string;
  assetId: string;
  /** Solo sin elemento: con él, la estancia es la suya. */
  roomId: string;
  dueDate: string;
  description: string;
  steps: readonly LineItem[];
  supplies: readonly LineItem[];
  /** Vacío: las del ajuste del módulo. */
  leadTimes: readonly number[];
  assigneeMode: MaintenanceAssigneeMode;
  assigneeMemberIds: readonly string[];
  rotationMemberIds: readonly string[];
  priority: MaintenancePriority;
  minutes: string;
  requiresProfessional: boolean;
  contactId: string | null;
  templateKey: string | null;
}

export function newTaskDraft(dueDate: PlainDate, preset: { propertyId?: string | undefined; assetId?: string | undefined } = {}): TaskDraft {
  return {
    title: "",
    propertyId: preset.propertyId ?? "",
    assetId: preset.assetId ?? "",
    roomId: "",
    dueDate,
    unit: "",
    every: "1",
    anchor: "DUE",
    description: "",
    steps: [],
    supplies: [],
    leadTimes: [],
    assigneeMode: "ANYONE",
    assigneeMemberIds: [],
    rotationMemberIds: [],
    priority: "NORMAL",
    minutes: "",
    requiresProfessional: false,
    contactId: null,
    templateKey: null,
  };
}

function recurrenceDraft(recurrence: Task["recurrence"]): RecurrenceDraft {
  return {
    unit: MAINTENANCE_RECURRENCE_UNITS.find((unit) => unit === recurrence?.unit) ?? "",
    every: String(recurrence?.every ?? 1),
    anchor: recurrence?.anchor === "COMPLETION" ? "COMPLETION" : "DUE",
  };
}

/** Los valores de una plantilla, ya copiados (RF-MAN-23 c): desde aquí la tarea es independiente. */
export function applyTemplate(draft: TaskDraft, template: Template): TaskDraft {
  return {
    ...draft,
    title: template.title,
    dueDate: template.suggestedDueDate,
    ...recurrenceDraft(template.recurrence),
    description: template.description ?? "",
    steps: template.checklist.map((step) => newLine(step.text)),
    supplies: template.supplies.map((text) => newLine(text)),
    minutes: template.estimatedMinutes === null ? "" : String(template.estimatedMinutes),
    requiresProfessional: template.requiresProfessional,
    templateKey: template.key,
  };
}

export function taskToDraft(task: Task): TaskDraft {
  return {
    title: task.title,
    propertyId: task.propertyId,
    assetId: task.assetId ?? "",
    roomId: task.assetId ? "" : (task.roomId ?? ""),
    dueDate: task.nextDueDate ?? "",
    ...recurrenceDraft(task.recurrence),
    description: task.description ?? "",
    steps: task.checklist.map(({ id, text }) => newLine(text, id)),
    supplies: task.supplies.map((text) => newLine(text)),
    leadTimes: task.leadTimes,
    assigneeMode: MAINTENANCE_ASSIGNEE_MODES.find((mode) => mode === task.assigneeMode) ?? "ANYONE",
    assigneeMemberIds: task.assigneeMode === "FIXED" ? task.assigneeMemberIds : [],
    rotationMemberIds: task.rotationMemberIds,
    priority: MAINTENANCE_PRIORITIES.find((priority) => priority === task.priority) ?? "NORMAL",
    minutes: task.estimatedMinutes === null ? "" : String(task.estimatedMinutes),
    requiresProfessional: task.requiresProfessional,
    contactId: task.contactId,
    templateKey: task.templateKey,
  };
}

export const wholeNumber = (text: string, min: number, max: number): number | null => {
  const value = Number(text);
  return /^\d+$/.test(text.trim()) && value >= min && value <= max ? value : null;
};
export const MAX_MINUTES = 100_000;
const lines = (items: readonly LineItem[]) => items.map(({ id, text }) => ({ ...(id ? { id } : {}), text: text.trim() })).filter((item) => item.text !== "");

/** Los turnos solo valen si se repite (RF-MAN-30); sin repetición, la tarea es de cualquiera. */
export const effectiveMode = (draft: Pick<TaskDraft, "unit" | "assigneeMode">): MaintenanceAssigneeMode => (draft.assigneeMode === "ROTATION" && draft.unit === "" ? "ANYONE" : draft.assigneeMode);

export type TaskDraftError = "title" | "dueDate" | "every" | "minutes" | "assignees" | "rotation";

/** El primer problema del borrador; `withDate`: en el alta, la primera fecha es obligatoria. */
export function taskDraftError(draft: TaskDraft, withDate: boolean): TaskDraftError | null {
  if (draft.title.trim() === "") return "title";
  if (withDate && !isPlainDate(draft.dueDate)) return "dueDate";
  if (draft.unit !== "" && wholeNumber(draft.every, 1, MAX_RECURRENCE_EVERY) === null) return "every";
  if (draft.minutes.trim() !== "" && wholeNumber(draft.minutes, 1, MAX_MINUTES) === null) return "minutes";
  const mode = effectiveMode(draft);
  if (mode === "FIXED" && draft.assigneeMemberIds.length === 0) return "assignees";
  return mode === "ROTATION" && draft.rotationMemberIds.length === 0 ? "rotation" : null;
}

export const draftRecurrence = (draft: RecurrenceDraft): TaskRecurrence | null => (draft.unit === "" ? null : { unit: draft.unit, every: Number(draft.every), anchor: draft.anchor });

function fields(draft: TaskDraft) {
  const mode = effectiveMode(draft);
  return {
    title: draft.title.trim(),
    ...(draft.propertyId ? { propertyId: draft.propertyId } : {}),
    assetId: draft.assetId || null,
    // Con elemento, la estancia es la suya y no se envía.
    ...(draft.assetId ? {} : { roomId: draft.roomId || null }),
    description: draft.description.trim() || null,
    checklist: lines(draft.steps),
    supplies: lines(draft.supplies).map((item) => item.text),
    recurrence: draftRecurrence(draft),
    leadTimes: [...draft.leadTimes].sort((a, b) => b - a),
    assigneeMode: mode,
    ...(mode === "FIXED" ? { assigneeMemberIds: [...draft.assigneeMemberIds] } : {}),
    ...(mode === "ROTATION" ? { rotationMemberIds: [...draft.rotationMemberIds] } : {}),
    priority: draft.priority,
    estimatedMinutes: draft.minutes.trim() === "" ? null : Number(draft.minutes),
    requiresProfessional: draft.requiresProfessional,
    contactId: draft.contactId,
  };
}

/** Entrada de `tasks.create`. Se envía todo: lo que se ve en el formulario manda sobre la plantilla. */
export function draftToCreate(draft: TaskDraft): CreateTaskInput {
  return { ...fields(draft), dueDate: draft.dueDate, ...(draft.templateKey ? { templateKey: draft.templateKey } : {}) };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Lo que cambia entre dos objetos: solo las claves con otro valor. */
export function changedFields<T extends object>(next: T, before: T): Partial<T> {
  return Object.fromEntries(Object.entries(next).filter(([key, value]) => !same(value, before[key as keyof T]))) as Partial<T>;
}

/**
 * Entrada de `tasks.update`: solo lo que cambia. Reenviar la repetición sin cambiarla podría
 * reiniciar la serie, y el turno sin cambiarlo, volver a empezar por el primero.
 */
export function draftToUpdate(draft: TaskDraft, original: TaskDraft): UpdateTaskInput {
  const changes = changedFields(fields(draft), fields(original));
  const mode = effectiveMode(draft);
  // La lista de miembros va siempre con su modo, y al revés.
  if (changes.assigneeMode !== undefined || changes.assigneeMemberIds !== undefined || changes.rotationMemberIds !== undefined) {
    changes.assigneeMode = mode;
    if (mode === "FIXED") changes.assigneeMemberIds = [...draft.assigneeMemberIds];
    if (mode === "ROTATION") changes.rotationMemberIds = [...draft.rotationMemberIds];
  }
  return changes;
}

// ---------------------------------------------------------------------------------------
// Plantillas del hogar (RF-MAN-25)

export interface TemplateDraft extends RecurrenceDraft {
  title: string;
  description: string;
  steps: readonly LineItem[];
  supplies: readonly LineItem[];
  categoryKeys: readonly string[];
  /** "1"…"12"; vacío, sin mes. */
  month: string;
  minutes: string;
  requiresProfessional: boolean;
}

export function templateToDraft(template: Template | null): TemplateDraft {
  return {
    title: template?.title ?? "",
    description: template?.description ?? "",
    steps: (template?.checklist ?? []).map(({ id, text }) => newLine(text, id)),
    supplies: (template?.supplies ?? []).map((text) => newLine(text)),
    categoryKeys: template?.assetCategoryKeys ?? [],
    month: template?.suggestedMonth ? String(template.suggestedMonth) : "",
    minutes: template?.estimatedMinutes ? String(template.estimatedMinutes) : "",
    requiresProfessional: template?.requiresProfessional ?? false,
    ...recurrenceDraft(template?.recurrence ?? null),
  };
}

export function templateDraftError(draft: TemplateDraft): TaskDraftError | null {
  if (draft.title.trim() === "") return "title";
  if (draft.unit !== "" && wholeNumber(draft.every, 1, MAX_RECURRENCE_EVERY) === null) return "every";
  return draft.minutes.trim() !== "" && wholeNumber(draft.minutes, 1, MAX_MINUTES) === null ? "minutes" : null;
}

export function templateInput(draft: TemplateDraft): CreateTemplateInput & { title: string } {
  return {
    title: draft.title.trim(),
    description: draft.description.trim() || null,
    checklist: lines(draft.steps),
    supplies: lines(draft.supplies).map((item) => item.text),
    assetCategoryKeys: [...draft.categoryKeys],
    recurrence: draftRecurrence(draft),
    suggestedMonth: draft.month === "" ? null : Number(draft.month),
    estimatedMinutes: draft.minutes.trim() === "" ? null : Number(draft.minutes),
    requiresProfessional: draft.requiresProfessional,
  };
}

// ---------------------------------------------------------------------------------------
// Lista

export const TASK_GROUPS = [...TASK_BUCKETS, "paused", "done"] as const;
export type TaskGroup = (typeof TASK_GROUPS)[number];

/** Grupos por plazo con «hoy» en la zona del hogar (RF-MAN-26); aparte, las que están en pausa y las hechas. */
export function groupTasks(tasks: readonly TaskSummary[], today: PlainDate): Array<{ group: TaskGroup; items: TaskSummary[] }> {
  const groupOf = (task: TaskSummary): TaskGroup => (task.status === "PAUSED" ? "paused" : task.status === "ACTIVE" ? taskBucket(task.nextDueDate, today) : "done");
  return TASK_GROUPS.map((group) => ({ group, items: tasks.filter((task) => groupOf(task) === group) })).filter((entry) => entry.items.length > 0);
}
