import { z } from "zod";
import { PET_TEMPLATE_SETS } from "./care-plan-templates";

// Ajustes del módulo por hogar (docs/spec/04-mascotas.md, apartado 4.17).

export const PET_WEIGHT_UNITS = ["kg", "lb"] as const;
export type PetWeightUnit = (typeof PET_WEIGHT_UNITS)[number];

export const petsSettingsSchema = z.object({
  /** Especies que muestran «Falta la identificación» sin microchip (RF-MAS-04 c). */
  identificationRequiredSpecies: z.array(z.string().min(1).max(40)).max(20),
  templateSet: z.enum(PET_TEMPLATE_SETS),
  /** Texto libre del hogar sobre su zona (RF-MAS-34 c). */
  regionNote: z.string().trim().max(500),
  /** Solo cómo se ve: se guarda en gramos. */
  weightUnit: z.enum(PET_WEIGHT_UNITS),
  /** Cumpleaños en el calendario (RF-MAS-11). */
  birthdayReminders: z.boolean(),
  /** Antelaciones de una pauta nueva, en días. */
  defaultLeadTimeDays: z.array(z.number().int().min(0).max(366)).max(5),
  /** «Añadir a Gastos» marcado por defecto en lo que lleva coste. */
  createExpenseByDefault: z.boolean(),
});
export type PetsSettings = z.infer<typeof petsSettingsSchema>;

/** Lo que no se envía no cambia. */
export const updateSettingsSchema = petsSettingsSchema.partial();
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

export const PETS_DEFAULT_SETTINGS: PetsSettings = {
  identificationRequiredSpecies: ["dog", "cat", "ferret"],
  templateSet: "none",
  regionNote: "",
  weightUnit: "kg",
  birthdayReminders: true,
  defaultLeadTimeDays: [14, 3],
  createExpenseByDefault: true,
};

/** Lo guardado, completado con los valores por defecto; un valor que no cumpla el esquema se ignora. */
export function resolveSettings(stored: Record<string, unknown>): PetsSettings {
  const settings: Record<string, unknown> = { ...PETS_DEFAULT_SETTINGS };
  for (const [key, schema] of Object.entries(petsSettingsSchema.shape)) {
    const parsed = schema.safeParse(stored[key]);
    if (parsed.success) settings[key] = parsed.data;
  }
  return settings as PetsSettings;
}

export const mergeSettings = (current: PetsSettings, input: UpdateSettingsInput): PetsSettings => ({ ...current, ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) });
