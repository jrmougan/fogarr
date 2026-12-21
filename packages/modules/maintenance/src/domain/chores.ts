import type { ReminderRecurrence } from "@fogarr/core/kernel";

// «Tareas del hogar» (RF-MAN-61 a RF-MAN-65): lo cotidiano (basura, limpieza, lavadoras). Son
// rutinas del núcleo, no tareas de mantenimiento: sin vivienda, elemento, intervención ni coste.

export interface ChorePreset {
  /** Texto: `maintenance.chorePreset.<key>`. */
  key: string;
  icon: string;
  recurrence: Pick<ReminderRecurrence, "unit" | "every" | "anchor"> & { weekdays?: readonly number[] };
}

/** Atajos del alta; solo rellenan el formulario. */
export const CHORE_PRESETS: readonly ChorePreset[] = [
  { key: "trash", icon: "Trash2", recurrence: { unit: "DAY", every: 1, anchor: "DUE" } },
  { key: "cleaning", icon: "House", recurrence: { unit: "WEEK", every: 1, anchor: "DUE", weekdays: [6] } },
  { key: "laundry", icon: "WashingMachine", recurrence: { unit: "WEEK", every: 1, anchor: "DUE", weekdays: [3, 7] } },
  { key: "bathroom", icon: "Droplets", recurrence: { unit: "WEEK", every: 1, anchor: "DUE", weekdays: [6] } },
  { key: "sheets", icon: "Repeat", recurrence: { unit: "WEEK", every: 2, anchor: "DUE", weekdays: [7] } },
  { key: "fridge", icon: "Refrigerator", recurrence: { unit: "MONTH", every: 1, anchor: "DUE" } },
];

/** `kind` del recordatorio y clave de su serie. */
export const CHORE_REMINDER_KIND = "maintenance.chore";
export const choreDedupeKey = (choreId: string): string => `maintenance:chore:${choreId}`;
