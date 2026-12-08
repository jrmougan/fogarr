import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { MaintenanceRecurrenceUnit } from "./types";

export interface TaskRecurrence {
  unit: MaintenanceRecurrenceUnit;
  every: number;
  /** DUE: desde la fecha prevista. COMPLETION: desde la fecha real («cada 6 meses desde la última vez»). */
  anchor: "DUE" | "COMPLETION";
}

/**
 * Siguiente vencimiento de una tarea periódica al completarla. Trabaja con fechas civiles;
 * los meses de 29 a 31 días se recortan al último día del mes.
 *
 * TODO(maintenance): resto de reglas puras de la especificación (rotación de asignados,
 * garantías, plantillas) con sus tests.
 */
export function nextDueDate(
  recurrence: TaskRecurrence,
  dates: { dueDate: PlainDate; completedOn: PlainDate },
): PlainDate {
  if (!Number.isInteger(recurrence.every) || recurrence.every < 1) {
    throw new RangeError("nextDueDate: `every` debe ser un entero >= 1");
  }
  const from = recurrence.anchor === "DUE" ? dates.dueDate : dates.completedOn;
  switch (recurrence.unit) {
    case "DAY":
      return addToPlainDate(from, { days: recurrence.every });
    case "WEEK":
      return addToPlainDate(from, { weeks: recurrence.every });
    case "MONTH":
      return addToPlainDate(from, { months: recurrence.every });
    case "YEAR":
      return addToPlainDate(from, { years: recurrence.every });
  }
}
