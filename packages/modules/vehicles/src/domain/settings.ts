import { z } from "zod";
import { COUNTRY_PROFILES, defaultCountryProfile } from "./country-profiles/index";

// Ajustes del módulo por hogar (docs/spec/05-vehiculos.md, apartado 4.3).

export const CONSUMPTION_FORMATS = ["PER_100_KM", "KM_PER_UNIT"] as const;
export type ConsumptionFormat = (typeof CONSUMPTION_FORMATS)[number];

const DAY = 1_440;
const leadTimes = z.array(z.number().int().min(0).max(527_040).multipleOf(DAY)).max(5);
/** Registros con importe: si pasan a Gastos por defecto (`<CostField>`, desmarcable en cada uno). */
const createExpense = z.object({ refuel: z.boolean(), homeCharge: z.boolean(), serviceRecord: z.boolean(), inspection: z.boolean(), insurancePolicy: z.boolean(), taxPayment: z.boolean(), fine: z.boolean(), otherCost: z.boolean() });
const leadTimesByKind = z.object({ itv: leadTimes, insurance: leadTimes, service: leadTimes, tax: leadTimes, fine: leadTimes });

export const vehiclesSettingsSchema = z.object({
  countryProfile: z.enum(COUNTRY_PROFILES),
  consumptionFormat: z.enum(CONSUMPTION_FORMATS),
  dueSoonKm: z.number().int().min(0).max(10_000),
  dueSoonDays: z.number().int().min(0).max(180),
  /** Días sin lecturas para pedir una (RF-VEH-07c); 0, nunca. */
  odometerNudgeDays: z.number().int().min(0).max(365),
  /** Minutos de antelación, en días enteros. */
  leadTimes: leadTimesByKind,
  createExpenseByDefault: createExpense,
});
export type VehiclesSettings = z.infer<typeof vehiclesSettingsSchema>;

/** Lo que no se envía no cambia; dentro de un grupo, tampoco. */
export const updateSettingsSchema = vehiclesSettingsSchema.partial().extend({ leadTimes: leadTimesByKind.partial().optional(), createExpenseByDefault: createExpense.partial().optional() });
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

export const VEHICLES_DEFAULT_SETTINGS: VehiclesSettings = {
  countryProfile: "GENERIC",
  consumptionFormat: "PER_100_KM",
  dueSoonKm: 1_000,
  dueSoonDays: 30,
  odometerNudgeDays: 60,
  leadTimes: { itv: [30 * DAY, 7 * DAY, DAY], insurance: [45 * DAY, 30 * DAY, 7 * DAY], service: [14 * DAY, 3 * DAY], tax: [14 * DAY, 3 * DAY], fine: [5 * DAY, DAY] },
  createExpenseByDefault: { refuel: true, homeCharge: false, serviceRecord: true, inspection: true, insurancePolicy: true, taxPayment: true, fine: false, otherCost: true },
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Lo guardado, completado con los valores por defecto; un valor que no cumpla el esquema se ignora. */
export function resolveSettings(stored: Record<string, unknown>, timeZone: string): VehiclesSettings {
  const settings: VehiclesSettings = { ...VEHICLES_DEFAULT_SETTINGS, countryProfile: defaultCountryProfile(timeZone) };
  const pick = <T extends Record<string, unknown>>(shape: Record<string, z.ZodType>, values: unknown, base: T): T => {
    const result: Record<string, unknown> = { ...base };
    for (const [key, schema] of Object.entries(shape)) {
      const parsed = schema.safeParse(isRecord(values) ? values[key] : undefined);
      if (parsed.success) result[key] = parsed.data;
    }
    return result as T;
  };
  const { leadTimes: _leadTimes, createExpenseByDefault: _createExpense, ...plain } = vehiclesSettingsSchema.shape;
  return {
    ...pick(plain, stored, settings),
    leadTimes: pick(leadTimesByKind.shape, stored.leadTimes, settings.leadTimes),
    createExpenseByDefault: pick(createExpense.shape, stored.createExpenseByDefault, settings.createExpenseByDefault),
  };
}

/** Ajustes con lo enviado aplicado. */
export function mergeSettings(current: VehiclesSettings, input: UpdateSettingsInput): VehiclesSettings {
  const defined = <T extends object>(value: T | undefined) => Object.fromEntries(Object.entries(value ?? {}).filter(([, item]) => item !== undefined));
  const { leadTimes: leads, createExpenseByDefault, ...plain } = input;
  return {
    ...current,
    ...defined(plain),
    leadTimes: { ...current.leadTimes, ...defined(leads) },
    createExpenseByDefault: { ...current.createExpenseByDefault, ...defined(createExpenseByDefault) },
  };
}
