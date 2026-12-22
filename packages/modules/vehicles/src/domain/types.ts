import { z } from "zod";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { openEnum } from "@fogarr/core/lib/open-enum";
import {
  DUE_KINDS,
  DUE_STATUSES,
  TIMELINE_KINDS,
  VEHICLE_ARCHIVE_REASONS,
  VEHICLE_CHARGE_KINDS,
  VEHICLE_COST_CATEGORIES,
  VEHICLE_ENERGY_KINDS,
  VEHICLE_FINE_STATUSES,
  VEHICLE_FUEL_TYPES,
  VEHICLE_INSPECTION_DATE_SOURCES,
  VEHICLE_INSPECTION_RESULTS,
  VEHICLE_INSURANCE_COVERAGES,
  VEHICLE_ISSUE_SEVERITIES,
  VEHICLE_ISSUE_STATUSES,
  VEHICLE_ODOMETER_SOURCES,
  VEHICLE_OTHER_COST_KINDS,
  VEHICLE_OWNERSHIP_KINDS,
  VEHICLE_PAYMENT_FREQUENCIES,
  VEHICLE_SERVICE_KINDS,
  VEHICLE_TYPES,
  VEHICLE_WARNINGS,
} from "./enums";

export * from "./enums";

// Esquemas de entrada y salida de «Vehículos» (docs/spec/05-vehiculos.md, apartados 4 y 5). Los
// servicios devuelven ESTOS tipos, nunca filas. Las entradas rechazan aquí lo que no tiene forma; lo
// que depende de otros datos lo comprueba el servicio. Los que llevan dentro un esquema del contrato
// del núcleo (el coste) están en `contract/schemas.ts`.

// ---------------------------------------------------------------------------------------
// Límites

export const MAX_ODOMETER_KM = 9_999_999;
/** 10 000 unidades y 1 000 por unidad: el producto cabe exacto en un entero de JavaScript. */
export const MAX_QUANTITY_MILLI = 10_000_000;
export const MAX_UNIT_PRICE_MILLIS = 1_000_000;
export const MAX_ATTACHMENTS = 20;
export const MAX_DRIVERS = 50;
export const MAX_PLANS_PER_RECORD = 50;
export const MAX_INITIAL_PLANS = 30;
/** Entradas del desglose de costes que viajan de una vez. */
export const MAX_COST_ENTRIES = 1_000;

// ---------------------------------------------------------------------------------------
// Piezas

export const idSchema = z.string().min(1).max(64);
const NUL = String.fromCharCode(0);
export const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !value.includes(NUL), "Carácter no válido");
/** Texto opcional que se puede vaciar con `null`. */
export const optionalText = (max: number) => text(max).nullable().optional();
export const plainDateSchema = z.string().refine((value) => isPlainDate(value) && value >= "1900-01-01" && value <= "2199-12-31", "Fecha no válida (YYYY-MM-DD, de 1900 a 2199)") as unknown as z.ZodType<PlainDate, PlainDate>;
const optionalDate = plainDateSchema.nullable().optional();
export const centsSchema = z.number().int().min(0).max(2_147_483_647);
const optionalCents = centsSchema.nullable().optional();
export const kmSchema = z.number().int().min(0).max(MAX_ODOMETER_KM);
const optionalKm = kmSchema.nullable().optional();
const positiveInt = (max: number) => z.number().int().min(1).max(max);
export const queryBoolean = z.union([z.boolean(), z.enum(["true", "false"])]).transform((value) => value === true || value === "true");
const attachmentIds = z.array(idSchema).max(MAX_ATTACHMENTS).optional();

/** Contacto enlazado: nunca se copia, se lee de la agenda. `null` sin `core.contact.read`. */
export const contactRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  phoneAlt: z.string().nullable(),
  emergencyPhone: z.string().nullable(),
  archived: z.boolean(),
});
export type ContactRef = z.infer<typeof contactRefSchema>;

/** Lo que recoge `<CostField>`; el importe viaja en el propio registro (`amountCents`). */
export const costOptionsSchema = z.object({
  paidByMemberId: idSchema.optional(),
  /** Sin él, lo que digan los ajustes del módulo para ese tipo de registro. */
  createExpense: z.boolean().optional(),
});
export type CostOptions = z.infer<typeof costOptionsSchema>;

export const deletedSchema = z.object({ id: z.string(), deleted: z.literal(true) });
export type Deleted = z.infer<typeof deletedSchema>;
/** Borrar un registro con coste: `false` conserva su gasto. */
export const removeCostableSchema = z.object({ deleteExpense: z.boolean().optional() });

const warnings = z.array(openEnum(VEHICLE_WARNINGS));
/** Quién lo creó y qué puede hacer con él quien mira. */
const audit = { createdByMemberId: z.string().nullable(), createdAt: z.string(), updatedAt: z.string(), canUpdate: z.boolean(), canDelete: z.boolean() };

// ---------------------------------------------------------------------------------------
// Vencimientos (garaje, ficha, widget)

export const dueItemSchema = z.object({
  /** Estable: identifica la fila en los clientes. */
  id: z.string(),
  kind: openEnum(DUE_KINDS),
  vehicleId: z.string(),
  vehicleName: z.string(),
  /** Ya traducido, sin el nombre del vehículo: «ITV», «Cambio de aceite». */
  title: z.string(),
  status: openEnum(DUE_STATUSES),
  /** `null`: un plan por kilómetros sin fecha estimada. */
  dueDate: z.string().nullable(),
  /** `true`: la fecha es una estimación por uso. */
  isEstimated: z.boolean(),
  /** Solo planes por kilómetros: a cuántos toca y cuántos faltan (negativo, pasados). */
  dueOdometerKm: z.number().int().nullable(),
  remainingKm: z.number().int().nullable(),
  /** Relativa a `/h/{householdId}`. */
  path: z.string(),
});
export type DueItem = z.infer<typeof dueItemSchema>;

// ---------------------------------------------------------------------------------------
// Ajustes que se editan en la ficha

export const quickFactsSchema = z.object({
  tyreSizeFront: text(40).optional(),
  tyreSizeRear: text(40).optional(),
  tyrePressureFront: text(40).optional(),
  tyrePressureRear: text(40).optional(),
  oilSpec: text(80).optional(),
  oilCapacityMl: positiveInt(100_000).optional(),
  notes: text(1_000).optional(),
});
export type QuickFacts = z.infer<typeof quickFactsSchema>;

export const driverSchema = z.object({ memberId: z.string(), isPrimary: z.boolean() });
export type VehicleDriver = z.infer<typeof driverSchema>;

// ---------------------------------------------------------------------------------------
// Vehículos

/** Ficha resumida de un vehículo (la del garaje). */
export const vehicleSchema = z.object({
  id: z.string(),
  type: openEnum(VEHICLE_TYPES),
  name: z.string(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  plate: z.string().nullable(),
  fuelType: openEnum(VEHICLE_FUEL_TYPES),
  currentOdometerKm: z.number().int().nullable(),
  /** Fecha civil "YYYY-MM-DD". */
  nextInspectionDate: z.string().nullable(),
  archivedAt: z.string().nullable(),
  /** @since 39 */
  currentOdometerDate: z.string().nullable(),
  /** @since 39 Foto de la ficha (rol `avatar`). */
  photoAttachmentId: z.string().nullable(),
  /** @since 39 Secciones de la ficha. */
  tracksOdometer: z.boolean(),
  tracksEnergy: z.boolean(),
  hasInspection: z.boolean(),
  hasInsurance: z.boolean(),
  hasTax: z.boolean(),
  /** @since 39 Milésimas de moneda por kWh, para proponer el importe de una recarga en casa. */
  homeElectricityPriceMillis: z.number().int().nullable(),
  /** @since 39 */
  drivers: z.array(driverSchema),
  /** @since 39 Quien mira es conductor habitual. */
  isMine: z.boolean(),
  /** @since 39 Lo más urgente de sus vencimientos; `OK` si no hay nada cerca. */
  status: openEnum(DUE_STATUSES),
  overdueCount: z.number().int(),
  dueSoonCount: z.number().int(),
  /** @since 39 El vencimiento más urgente. */
  nextDue: dueItemSchema.nullable(),
  /** @since 40 Averías sin resolver. */
  openIssueCount: z.number().int(),
});
export type Vehicle = z.infer<typeof vehicleSchema>;

export const vehicleListInputSchema = z.object({
  /** `true`: solo los archivados. Por defecto, solo los que no lo están. */
  archived: queryBoolean.optional(),
  /** Solo los que conduce quien mira (RF-VEH-33). */
  mine: queryBoolean.optional(),
});
export type VehicleListInput = z.input<typeof vehicleListInputSchema>;

const sections = {
  tracksOdometer: z.boolean().optional(),
  tracksEnergy: z.boolean().optional(),
  hasInspection: z.boolean().optional(),
  hasInsurance: z.boolean().optional(),
  hasTax: z.boolean().optional(),
};
/** Lo editable de la ficha, común al alta y a la edición. `null` vacía. */
const vehicleFields = {
  fuelType: z.enum(VEHICLE_FUEL_TYPES).optional(),
  make: optionalText(60),
  model: optionalText(60),
  trim: optionalText(80),
  modelYear: z.number().int().min(1880).max(2200).nullable().optional(),
  /** Se guarda normalizada. */
  plate: z.string().trim().max(24).nullable().optional(),
  vin: z.string().trim().max(32).nullable().optional(),
  firstRegistrationDate: optionalDate,
  registrationCountry: z.string().regex(/^[A-Z]{2}$/).nullable().optional(),
  environmentalLabel: optionalText(16),
  color: optionalText(30),
  displacementCc: positiveInt(100_000).nullable().optional(),
  powerKw: positiveInt(10_000).nullable().optional(),
  /** Potencia fiscal (CVF), con dos decimales. */
  fiscalHorsepower: z.number().min(0).max(999.99).multipleOf(0.01).nullable().optional(),
  tankCapacityMl: positiveInt(5_000_000).nullable().optional(),
  batteryCapacityWh: positiveInt(5_000_000).nullable().optional(),
  homeElectricityPriceMillis: z.number().int().min(0).max(MAX_UNIT_PRICE_MILLIS).nullable().optional(),
  quickFacts: quickFactsSchema.nullable().optional(),
  estimatedAnnualKm: z.number().int().min(0).max(1_000_000).nullable().optional(),
  /** Confirmada o corregida a mano (RF-VEH-20). */
  nextInspectionDate: optionalDate,
  isInspectionExempt: z.boolean().optional(),
  isTaxExempt: z.boolean().optional(),
  ownershipKind: z.enum(VEHICLE_OWNERSHIP_KINDS).optional(),
  purchaseDate: optionalDate,
  /** Solo un dato de la ficha: no crea gasto. */
  purchasePriceCents: optionalCents,
  /** Con `purchaseDate`, es además la primera lectura. */
  purchaseOdometerKm: optionalKm,
  estimatedValueCents: optionalCents,
  estimatedValueDate: optionalDate,
  notes: optionalText(5_000),
  /** Foto de la ficha: un adjunto ya subido. */
  photoAttachmentId: idSchema.nullable().optional(),
  ...sections,
};
const driversInput = z.array(z.object({ memberId: idSchema, isPrimary: z.boolean().optional() })).max(MAX_DRIVERS);

/** Lo editable de un plan de mantenimiento. */
const planFields = {
  /** Uno de los dos, o los dos: vence lo que ocurra antes. */
  intervalKm: positiveInt(1_000_000).nullable().optional(),
  intervalMonths: positiveInt(600).nullable().optional(),
  /** Punto de partida. Sin él, hoy y los kilómetros actuales, como estimación. */
  baselineDate: plainDateSchema.optional(),
  baselineOdometerKm: optionalKm,
  notes: optionalText(2_000),
};
export const createServicePlanSchema = z.object({ title: text(80), ...planFields });

export const createVehicleSchema = z.object({
  type: z.enum(VEHICLE_TYPES),
  name: text(60),
  ...vehicleFields,
  /** Lectura de hoy. */
  currentOdometerKm: kmSchema.optional(),
  drivers: driversInput.optional(),
  /** @since 40 Planes elegidos entre las plantillas (`serviceTemplates.list`), con sus intervalos (RF-VEH-15). */
  plans: z.array(createServicePlanSchema).max(MAX_INITIAL_PLANS).optional(),
});
export type CreateVehicleInput = z.infer<typeof createVehicleSchema>;

export const updateVehicleSchema = z.object({ type: z.enum(VEHICLE_TYPES).optional(), name: text(60).optional(), ...vehicleFields });
export type UpdateVehicleInput = z.infer<typeof updateVehicleSchema>;

/** Sustituye la lista. Sin principal marcado, lo es el primero. */
export const replaceDriversSchema = z.object({ drivers: driversInput });

export const archiveVehicleSchema = z.object({
  reason: z.enum(VEHICLE_ARCHIVE_REASONS).optional(),
  /** Por defecto, hoy. */
  disposalDate: plainDateSchema.optional(),
  salePriceCents: centsSchema.optional(),
  /** Kilómetros finales: es además la última lectura. */
  finalOdometerKm: kmSchema.optional(),
});

/** Uso estimado: kilómetros al año al ritmo actual. */
export const usageSchema = z.object({ annualKm: z.number().int(), source: openEnum(["READINGS", "DECLARED"]) });

// ---------------------------------------------------------------------------------------
// Cuentakilómetros

export const odometerReadingSchema = z.object({
  id: z.string(),
  vehicleId: z.string(),
  readingDate: z.string(),
  /** Lo que marcaba. */
  odometerKm: z.number().int(),
  /** Acumulados, contando los cambios de cuentakilómetros. Sin cambios, lo mismo. */
  totalKm: z.number().int(),
  source: openEnum(VEHICLE_ODOMETER_SOURCES),
  /** Solo `REPLACEMENT`: lo último que marcó el anterior. */
  previousFinalKm: z.number().int().nullable(),
  note: z.string().nullable(),
  /** El registro del que sale (relativa a `/h/{householdId}`); `null` en las que se apuntan a mano. */
  sourcePath: z.string().nullable(),
  ...audit,
});
export type OdometerReading = z.infer<typeof odometerReadingSchema>;
export const odometerReadingWrittenSchema = odometerReadingSchema.extend({ warnings });

export const createOdometerReadingSchema = z.object({
  /** Generado en el cliente (cuid2): repetir el alta no la duplica. */
  id: idSchema.optional(),
  /** Por defecto, hoy. */
  readingDate: plainDateSchema.optional(),
  odometerKm: kmSchema,
  note: optionalText(200),
});
export const updateOdometerReadingSchema = z.object({ readingDate: plainDateSchema.optional(), odometerKm: kmSchema.optional(), previousFinalKm: kmSchema.optional(), note: optionalText(200) });
/** Cambio de cuentakilómetros (RF-VEH-50). */
export const replaceOdometerSchema = z.object({
  readingDate: plainDateSchema.optional(),
  /** Lo último que marcó el viejo. */
  previousFinalKm: kmSchema,
  /** Lo que marca el nuevo al ponerlo. */
  odometerKm: kmSchema,
  note: optionalText(200),
});

/** La lectura con la que choca (422 `ODOMETER_INCONSISTENT`). */
export const odometerConflictDataSchema = z.object({ readingDate: z.string(), odometerKm: z.number().int(), relation: openEnum(["EARLIER", "LATER"]) });
export type OdometerConflictData = z.infer<typeof odometerConflictDataSchema>;

// ---------------------------------------------------------------------------------------
// Repostajes y consumo

/** Tramo de consumo que cierra un repostaje (RF-VEH-10). */
export const consumptionSegmentSchema = z.object({
  distanceKm: z.number().int(),
  quantityMilli: z.number().int(),
  /** Milésimas de unidad por 100 km: 6,40 L/100 km → 6400. */
  consumptionMilliPer100Km: z.number().int(),
  /** Céntimos por 100 km; `null` si a algún repostaje del tramo le falta el importe. */
  costCentsPer100Km: z.number().int().nullable(),
});
export type ConsumptionSegmentView = z.infer<typeof consumptionSegmentSchema>;

export const refuelSchema = z.object({
  id: z.string(),
  vehicleId: z.string(),
  refuelDate: z.string(),
  energyKind: openEnum(VEHICLE_ENERGY_KINDS),
  /** Milésimas de la unidad de su energía (mL, g o Wh). */
  quantityMilli: z.number().int(),
  amountCents: z.number().int().nullable(),
  /** Milésimas de moneda por unidad: 1,459 €/L → 1459. */
  unitPriceMillis: z.number().int().nullable(),
  odometerKm: z.number().int().nullable(),
  isFullTank: z.boolean(),
  missedPrevious: z.boolean(),
  chargeKind: openEnum(VEHICLE_CHARGE_KINDS).nullable(),
  station: z.string().nullable(),
  notes: z.string().nullable(),
  receiptAttachmentIds: z.array(z.string()),
  /** El tramo que cierra; `null` si no cierra ninguno válido. */
  segment: consumptionSegmentSchema.nullable(),
  ...audit,
});
export type Refuel = z.infer<typeof refuelSchema>;

const refuelFields = {
  refuelDate: plainDateSchema.optional(),
  energyKind: z.enum(VEHICLE_ENERGY_KINDS).optional(),
  odometerKm: optionalKm,
  isFullTank: z.boolean().optional(),
  missedPrevious: z.boolean().optional(),
  /** Solo electricidad. */
  chargeKind: z.enum(VEHICLE_CHARGE_KINDS).nullable().optional(),
  station: optionalText(120),
  notes: optionalText(2_000),
  receiptAttachmentIds: attachmentIds,
  cost: costOptionsSchema.optional(),
};
const quantityMilli = z.number().int().min(1).max(MAX_QUANTITY_MILLI);
const unitPriceMillis = z.number().int().min(0).max(MAX_UNIT_PRICE_MILLIS);
export const createRefuelSchema = z.object({
  id: idSchema.optional(),
  /** Con dos de los tres (cantidad, precio e importe), el servidor calcula el que falta. */
  quantityMilli: quantityMilli.optional(),
  unitPriceMillis: unitPriceMillis.optional(),
  amountCents: centsSchema.optional(),
  ...refuelFields,
});
export type CreateRefuelInput = z.infer<typeof createRefuelSchema>;
/** Al cambiar uno de los tres valores sin enviar los demás, el precio por unidad se recalcula. */
export const updateRefuelSchema = z.object({ quantityMilli: quantityMilli.optional(), unitPriceMillis: unitPriceMillis.nullable().optional(), amountCents: optionalCents, ...refuelFields });
export type UpdateRefuelInput = z.infer<typeof updateRefuelSchema>;

export const refuelListInputSchema = z.object({ energyKind: z.enum(VEHICLE_ENERGY_KINDS).optional() });
export const addAttachmentSchema = z.object({ attachmentId: idSchema });

export const rangeInputSchema = z.object({ from: plainDateSchema.optional(), to: plainDateSchema.optional() });
export const consumptionSchema = z.object({
  /** `null`: sin límite por ese lado. */
  from: z.string().nullable(),
  to: z.string().nullable(),
  energies: z.array(
    z.object({
      energyKind: openEnum(VEHICLE_ENERGY_KINDS),
      /** Tramos válidos que se cierran en el periodo, del más antiguo al más reciente. */
      segments: z.array(consumptionSegmentSchema.extend({ refuelId: z.string(), date: z.string() })),
      averageMilliPer100Km: z.number().int().nullable(),
      lastMilliPer100Km: z.number().int().nullable(),
      bestMilliPer100Km: z.number().int().nullable(),
      worstMilliPer100Km: z.number().int().nullable(),
      costCentsPer100Km: z.number().int().nullable(),
      /** De TODOS los repostajes del periodo, cierren tramo o no. */
      totalQuantityMilli: z.number().int(),
      totalAmountCents: z.number().int(),
      averageUnitPriceMillis: z.number().int().nullable(),
    }),
  ),
  /** Con dos energías, la cifra comparable: la suma de las dos (apartado 3.11, regla 8). */
  combinedCostCentsPer100Km: z.number().int().nullable(),
  months: z.array(z.object({ month: z.string(), amountCents: z.number().int() })),
  currency: z.string(),
});
export type Consumption = z.infer<typeof consumptionSchema>;

// ---------------------------------------------------------------------------------------
// Planes de mantenimiento

export const servicePlanSchema = z.object({
  id: z.string(),
  vehicleId: z.string(),
  title: z.string(),
  intervalKm: z.number().int().nullable(),
  intervalMonths: z.number().int().nullable(),
  lastDoneDate: z.string(),
  lastDoneOdometerKm: z.number().int().nullable(),
  /** «Punto de partida estimado»: nadie dijo cuándo fue la última vez. */
  isBaselineEstimated: z.boolean(),
  /** La intervención de la que sale la última vez. */
  lastServiceRecordId: z.string().nullable(),
  isActive: z.boolean(),
  notes: z.string().nullable(),
  /** Lo que marcará el cuentakilómetros actual. */
  nextDueOdometerKm: z.number().int().nullable(),
  nextDueDate: z.string().nullable(),
  estimatedKmDueDate: z.string().nullable(),
  effectiveDueDate: z.string().nullable(),
  remainingKm: z.number().int().nullable(),
  /** `OK` en uno inactivo o de un vehículo archivado. */
  status: openEnum(DUE_STATUSES),
  /** Por kilómetros y sin poder estimar cuándo: «añade lecturas para poder avisarte» (RF-VEH-36 c). */
  needsReadings: z.boolean(),
  ...audit,
});
export type ServicePlan = z.infer<typeof servicePlanSchema>;

export const updateServicePlanSchema = z.object({ title: text(80).optional(), isActive: z.boolean().optional(), ...planFields });

// ---------------------------------------------------------------------------------------
// Intervenciones

export const serviceRecordSchema = z.object({
  id: z.string(),
  vehicleId: z.string(),
  kind: openEnum(VEHICLE_SERVICE_KINDS),
  serviceDate: z.string(),
  odometerKm: z.number().int().nullable(),
  title: z.string(),
  workshopContactId: z.string().nullable(),
  workshopContact: contactRefSchema.nullable(),
  /** @since 40 La avería que arregla (RF-VEH-19). */
  issue: z.object({ id: z.string(), title: z.string() }).nullable(),
  isSelfService: z.boolean(),
  description: z.string().nullable(),
  amountCents: z.number().int().nullable(),
  warrantyUntilDate: z.string().nullable(),
  warrantyUntilKm: z.number().int().nullable(),
  /** «Pendiente de completar»: nació al marcar el recordatorio de un plan. */
  needsReview: z.boolean(),
  /** Planes que cumplió. */
  plans: z.array(z.object({ id: z.string(), title: z.string() })),
  invoiceAttachmentIds: z.array(z.string()),
  photoAttachmentIds: z.array(z.string()),
  ...audit,
});
export type ServiceRecord = z.infer<typeof serviceRecordSchema>;

const serviceRecordFields = {
  kind: z.enum(VEHICLE_SERVICE_KINDS).optional(),
  serviceDate: plainDateSchema.optional(),
  odometerKm: optionalKm,
  workshopContactId: idSchema.nullable().optional(),
  isSelfService: z.boolean().optional(),
  description: optionalText(5_000),
  amountCents: optionalCents,
  warrantyUntilDate: optionalDate,
  warrantyUntilKm: optionalKm,
  /** @since 40 La avería que arregla: al enlazarla queda resuelta. `null` la suelta. */
  issueId: idSchema.nullable().optional(),
  /** El conjunto completo de los planes que cumple. */
  servicePlanIds: z.array(idSchema).max(MAX_PLANS_PER_RECORD).optional(),
  invoiceAttachmentIds: attachmentIds,
  photoAttachmentIds: attachmentIds,
  cost: costOptionsSchema.optional(),
};
export const createServiceRecordSchema = z.object({ title: text(120), ...serviceRecordFields });
export type CreateServiceRecordInput = z.infer<typeof createServiceRecordSchema>;
/** Cualquier edición quita «pendiente de completar». */
export const updateServiceRecordSchema = z.object({ title: text(120).optional(), ...serviceRecordFields });
export type UpdateServiceRecordInput = z.infer<typeof updateServiceRecordSchema>;
export const serviceRecordListInputSchema = z.object({ servicePlanId: idSchema.optional() });

// ---------------------------------------------------------------------------------------
// ITV

export const inspectionSchema = z.object({
  id: z.string(),
  vehicleId: z.string(),
  inspectionDate: z.string(),
  result: openEnum(VEHICLE_INSPECTION_RESULTS),
  /** Favorable: hasta cuándo vale. */
  validUntilDate: z.string().nullable(),
  /** No favorable: fecha límite para repetirla. */
  recheckByDate: z.string().nullable(),
  /** No favorable y sin una favorable posterior (RF-VEH-22). */
  isPendingRecheck: z.boolean(),
  stationContactId: z.string().nullable(),
  stationContact: contactRefSchema.nullable(),
  reportNumber: z.string().nullable(),
  odometerKm: z.number().int().nullable(),
  defects: z.string().nullable(),
  amountCents: z.number().int().nullable(),
  documentAttachmentIds: z.array(z.string()),
  ...audit,
});
export type Inspection = z.infer<typeof inspectionSchema>;

const inspectionFields = {
  /** Sin ella, la que proponga el perfil de país, si puede. */
  validUntilDate: optionalDate,
  recheckByDate: optionalDate,
  stationContactId: idSchema.nullable().optional(),
  reportNumber: optionalText(60),
  odometerKm: optionalKm,
  defects: optionalText(5_000),
  amountCents: optionalCents,
  documentAttachmentIds: attachmentIds,
  cost: costOptionsSchema.optional(),
};
export const createInspectionSchema = z.object({ inspectionDate: plainDateSchema.optional(), result: z.enum(VEHICLE_INSPECTION_RESULTS), ...inspectionFields });
export type CreateInspectionInput = z.infer<typeof createInspectionSchema>;
export const updateInspectionSchema = z.object({ inspectionDate: plainDateSchema.optional(), result: z.enum(VEHICLE_INSPECTION_RESULTS).optional(), ...inspectionFields });
export type UpdateInspectionInput = z.infer<typeof updateInspectionSchema>;

// ---------------------------------------------------------------------------------------
// Pólizas

export const insurancePolicySchema = z.object({
  id: z.string(),
  vehicleId: z.string(),
  insurerContactId: z.string().nullable(),
  insurerContact: contactRefSchema.nullable(),
  policyNumber: z.string().nullable(),
  coverage: openEnum(VEHICLE_INSURANCE_COVERAGES),
  excessCents: z.number().int().nullable(),
  startDate: z.string(),
  /** Último día de cobertura. */
  endDate: z.string(),
  /** Prima total del periodo. */
  amountCents: z.number().int().nullable(),
  /** @since 40 Cuándo se paga la prima: la fecha de su coste y de su gasto. `null`, sin prima. */
  paidOn: z.string().nullable(),
  paymentFrequency: openEnum(VEHICLE_PAYMENT_FREQUENCIES),
  autoRenews: z.boolean(),
  policyholderMemberId: z.string().nullable(),
  assistanceContactId: z.string().nullable(),
  assistanceContact: contactRefSchema.nullable(),
  previousPolicyId: z.string().nullable(),
  /** Diferencia de prima con la que renueva, en céntimos con signo. */
  amountDeltaCents: z.number().int().nullable(),
  notes: z.string().nullable(),
  /** Cubre hoy. */
  isCurrent: z.boolean(),
  documentAttachmentIds: z.array(z.string()),
  ...audit,
});
export type InsurancePolicy = z.infer<typeof insurancePolicySchema>;

const policyFields = {
  policyNumber: optionalText(60),
  coverage: z.enum(VEHICLE_INSURANCE_COVERAGES).optional(),
  excessCents: optionalCents,
  amountCents: optionalCents,
  /** Con prima y sin fecha, hoy. No puede ser futura: Gastos no admite gastos futuros. */
  paidOn: plainDateSchema.optional(),
  paymentFrequency: z.enum(VEHICLE_PAYMENT_FREQUENCIES).optional(),
  autoRenews: z.boolean().optional(),
  policyholderMemberId: idSchema.nullable().optional(),
  assistanceContactId: idSchema.nullable().optional(),
  notes: optionalText(5_000),
  documentAttachmentIds: attachmentIds,
  cost: costOptionsSchema.optional(),
};
export const createPolicySchema = z.object({ insurerContactId: idSchema, startDate: plainDateSchema, endDate: plainDateSchema, ...policyFields });
export type CreatePolicyInput = z.infer<typeof createPolicySchema>;
export const updatePolicySchema = z.object({ insurerContactId: idSchema.nullable().optional(), startDate: plainDateSchema.optional(), endDate: plainDateSchema.optional(), ...policyFields });
export type UpdatePolicyInput = z.infer<typeof updatePolicySchema>;
/** Lo que no se envía se copia de la anterior; las fechas, el periodo siguiente (RF-VEH-24). La prima no se copia. */
export const renewPolicySchema = z.object({ insurerContactId: idSchema.optional(), startDate: plainDateSchema.optional(), endDate: plainDateSchema.optional(), ...policyFields });
export type RenewPolicyInput = z.infer<typeof renewPolicySchema>;

// ---------------------------------------------------------------------------------------
// Plantillas de plan y averías

export const serviceTemplateSchema = z.object({ key: z.string(), /** Ya traducido. */ name: z.string(), intervalKm: z.number().int().nullable(), intervalMonths: z.number().int().nullable() });
export type ServiceTemplateView = z.infer<typeof serviceTemplateSchema>;
/** `tracksOdometer`: por defecto, lo habitual en ese tipo. */
export const serviceTemplateInputSchema = z.object({ type: z.enum(VEHICLE_TYPES), fuelType: z.enum(VEHICLE_FUEL_TYPES).optional(), tracksOdometer: queryBoolean.optional() });

export const issueSchema = z.object({
  id: z.string(),
  vehicleId: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  occurredDate: z.string(),
  odometerKm: z.number().int().nullable(),
  severity: openEnum(VEHICLE_ISSUE_SEVERITIES),
  status: openEnum(VEHICLE_ISSUE_STATUSES),
  resolvedDate: z.string().nullable(),
  /** Reparaciones enlazadas, la más reciente primero (RF-VEH-19 a). */
  repairs: z.array(z.object({ id: z.string(), title: z.string(), serviceDate: z.string(), amountCents: z.number().int().nullable() })),
  photoAttachmentIds: z.array(z.string()),
  ...audit,
});
export type Issue = z.infer<typeof issueSchema>;
export const issueWrittenSchema = issueSchema.extend({ warnings });
const issueFields = { description: optionalText(5_000), occurredDate: plainDateSchema.optional(), odometerKm: optionalKm, severity: z.enum(VEHICLE_ISSUE_SEVERITIES).optional(), photoAttachmentIds: attachmentIds };
export const createIssueSchema = z.object({ /** Generado en el cliente (cuid2): repetir el alta no la duplica. */ id: idSchema.optional(), title: text(120), ...issueFields });
export type CreateIssueInput = z.infer<typeof createIssueSchema>;
/** `status`, el valor que se quiere, nunca una alternancia. Al resolverla sin fecha, hoy. */
export const updateIssueSchema = z.object({ title: text(120).optional(), status: z.enum(VEHICLE_ISSUE_STATUSES).optional(), resolvedDate: plainDateSchema.optional(), ...issueFields });
export type UpdateIssueInput = z.infer<typeof updateIssueSchema>;
/** `open=true`: solo las que siguen sin resolver. */
export const issueListInputSchema = z.object({ open: queryBoolean.optional() });

// ---------------------------------------------------------------------------------------
// Impuesto, multas y otros costes

export const taxPaymentSchema = z.object({
  id: z.string(),
  vehicleId: z.string(),
  year: z.number().int(),
  /** Pagado, el importe de verdad; pendiente, el que se espera. */
  amountCents: z.number().int().nullable(),
  /** Copiado del año anterior: aún no lo ha confirmado nadie. */
  isAmountEstimated: z.boolean(),
  /** Fin del periodo voluntario. */
  dueDate: z.string().nullable(),
  /** `null`: pendiente. */
  paidOn: z.string().nullable(),
  municipality: z.string().nullable(),
  notes: z.string().nullable(),
  receiptAttachmentIds: z.array(z.string()),
  ...audit,
});
export type TaxPayment = z.infer<typeof taxPaymentSchema>;
const taxFields = { amountCents: optionalCents, dueDate: optionalDate, municipality: optionalText(80), notes: optionalText(2_000), receiptAttachmentIds: attachmentIds, cost: costOptionsSchema.optional() };
const taxYear = z.number().int().min(1950).max(2199);
/** Con `paidOn` nace pagado, como al llamar a `pay`. */
export const createTaxPaymentSchema = z.object({ year: taxYear, paidOn: plainDateSchema.optional(), ...taxFields });
export type CreateTaxPaymentInput = z.infer<typeof createTaxPaymentSchema>;
/** `paidOn: null` lo devuelve a pendiente y borra su coste; una fecha solo corrige la de uno ya pagado. */
export const updateTaxPaymentSchema = z.object({ year: taxYear.optional(), paidOn: optionalDate, ...taxFields });
export type UpdateTaxPaymentInput = z.infer<typeof updateTaxPaymentSchema>;
/** Sin importe, el que tuviera apuntado; sin fecha, hoy. */
export const payTaxSchema = z.object({ amountCents: centsSchema.optional(), paidOn: plainDateSchema.optional(), receiptAttachmentIds: attachmentIds, cost: costOptionsSchema.optional() });

export const fineSchema = z.object({
  id: z.string(),
  vehicleId: z.string(),
  offenseDate: z.string(),
  notifiedOn: z.string().nullable(),
  authority: z.string().nullable(),
  referenceNumber: z.string().nullable(),
  description: z.string(),
  location: z.string().nullable(),
  /** Importe nominal. */
  fullAmountCents: z.number().int(),
  reducedAmountCents: z.number().int().nullable(),
  /** Último día del pronto pago. */
  reducedUntilDate: z.string().nullable(),
  pointsDeducted: z.number().int(),
  driverMemberId: z.string().nullable(),
  status: openEnum(VEHICLE_FINE_STATUSES),
  paidOn: z.string().nullable(),
  /** Lo que se pagó; `null` si no está pagada. */
  amountCents: z.number().int().nullable(),
  notes: z.string().nullable(),
  documentAttachmentIds: z.array(z.string()),
  ...audit,
});
export type Fine = z.infer<typeof fineSchema>;
const fineFields = {
  notifiedOn: optionalDate,
  authority: optionalText(80),
  referenceNumber: optionalText(60),
  location: optionalText(120),
  reducedAmountCents: optionalCents,
  reducedUntilDate: optionalDate,
  pointsDeducted: z.number().int().min(0).max(12).optional(),
  driverMemberId: idSchema.nullable().optional(),
  notes: optionalText(5_000),
  documentAttachmentIds: attachmentIds,
};
export const createFineSchema = z.object({ offenseDate: plainDateSchema.optional(), description: text(200), fullAmountCents: centsSchema, ...fineFields });
export type CreateFineInput = z.infer<typeof createFineSchema>;
/** `PAID` solo llega con `fines.pay`. Otro estado en una pagada borra su pago y su coste. */
export const updateFineSchema = z.object({
  offenseDate: plainDateSchema.optional(),
  description: text(200).optional(),
  fullAmountCents: centsSchema.optional(),
  status: z.enum(["PENDING", "APPEALED", "CANCELLED"]).optional(),
  /** Solo en una pagada: corrige el pago. */
  paidOn: plainDateSchema.optional(),
  amountCents: centsSchema.optional(),
  cost: costOptionsSchema.optional(),
  ...fineFields,
});
export type UpdateFineInput = z.infer<typeof updateFineSchema>;
/** Sin fecha, hoy; sin importe, el reducido si ese día aún vale y, si no, el nominal. */
export const payFineSchema = z.object({ amountCents: centsSchema.optional(), paidOn: plainDateSchema.optional(), cost: costOptionsSchema.optional() });

export const otherCostSchema = z.object({
  id: z.string(),
  vehicleId: z.string(),
  kind: openEnum(VEHICLE_OTHER_COST_KINDS),
  costDate: z.string(),
  description: z.string(),
  amountCents: z.number().int(),
  /** Solo un dato: no crea lectura. */
  odometerKm: z.number().int().nullable(),
  receiptAttachmentIds: z.array(z.string()),
  ...audit,
});
export type OtherCost = z.infer<typeof otherCostSchema>;
const otherCostFields = { kind: z.enum(VEHICLE_OTHER_COST_KINDS).optional(), costDate: plainDateSchema.optional(), odometerKm: optionalKm, receiptAttachmentIds: attachmentIds, cost: costOptionsSchema.optional() };
export const createOtherCostSchema = z.object({ description: text(200), amountCents: centsSchema, ...otherCostFields });
export type CreateOtherCostInput = z.infer<typeof createOtherCostSchema>;
export const updateOtherCostSchema = z.object({ description: text(200).optional(), amountCents: centsSchema.optional(), ...otherCostFields });
export type UpdateOtherCostInput = z.infer<typeof updateOtherCostSchema>;

// ---------------------------------------------------------------------------------------
// Ficha completa, resumen y costes

export const vehicleDetailSchema = vehicleSchema.extend({
  trim: z.string().nullable(),
  modelYear: z.number().int().nullable(),
  vin: z.string().nullable(),
  firstRegistrationDate: z.string().nullable(),
  registrationCountry: z.string().nullable(),
  environmentalLabel: z.string().nullable(),
  color: z.string().nullable(),
  displacementCc: z.number().int().nullable(),
  powerKw: z.number().int().nullable(),
  fiscalHorsepower: z.number().nullable(),
  tankCapacityMl: z.number().int().nullable(),
  batteryCapacityWh: z.number().int().nullable(),
  quickFacts: quickFactsSchema.nullable(),
  estimatedAnnualKm: z.number().int().nullable(),
  nextInspectionSource: openEnum(VEHICLE_INSPECTION_DATE_SOURCES).nullable(),
  isInspectionExempt: z.boolean(),
  isTaxExempt: z.boolean(),
  ownershipKind: openEnum(VEHICLE_OWNERSHIP_KINDS),
  purchaseDate: z.string().nullable(),
  purchasePriceCents: z.number().int().nullable(),
  purchaseOdometerKm: z.number().int().nullable(),
  estimatedValueCents: z.number().int().nullable(),
  estimatedValueDate: z.string().nullable(),
  archiveReason: openEnum(VEHICLE_ARCHIVE_REASONS).nullable(),
  disposalDate: z.string().nullable(),
  salePriceCents: z.number().int().nullable(),
  notes: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  usage: usageSchema.nullable(),
  /** Todos sus vencimientos con aviso, del más urgente al menos. */
  upcoming: z.array(dueItemSchema),
  /** Las que cubren hoy (pueden solaparse). */
  currentPolicies: z.array(insurancePolicySchema),
  /** Fecha orientativa del perfil de país; `null` si ya hay una confirmada o no hay regla. */
  suggestedInspectionDate: z.string().nullable(),
  /** Inspección no favorable por superar. */
  pendingRecheck: inspectionSchema.nullable(),
  /** @since 40 Averías sin resolver, de la más grave a la menos. */
  openIssues: z.array(issueSchema),
  /** @since 40 Quien mira puede borrarlo para siempre (RF-VEH-05). */
  canRemove: z.boolean(),
  /** @since 41 Documentos del archivador que tienen los gastos de este vehículo: se van con los que se borren al borrarlo. Solo con `canRemove`. */
  expenseDocumentCount: z.number().int().min(0).optional(),
  /** Consumo medio de los últimos 12 meses, por energía. */
  averageConsumption: z.array(z.object({ energyKind: openEnum(VEHICLE_ENERGY_KINDS), averageMilliPer100Km: z.number().int() })),
});
export type VehicleDetail = z.infer<typeof vehicleDetailSchema>;
export const vehicleWrittenSchema = vehicleDetailSchema.extend({ warnings });
export type VehicleWritten = z.infer<typeof vehicleWrittenSchema>;

/** Garaje y widget (RF-VEH-37). */
export const vehiclesOverviewSchema = z.object({
  /** Vencidos y próximos de todos los vehículos, por urgencia; como mucho 20. */
  upcoming: z.array(dueItemSchema),
  /** Sin contar los archivados. */
  vehicleCount: z.number().int(),
  /** El que se preselecciona al repostar (RF-VEH-08 d). */
  suggestedVehicleId: z.string().nullable(),
  /** @since 40 Averías sin resolver, de la más grave a la menos; como mucho 20. */
  openIssues: z.array(z.object({ id: z.string(), vehicleId: z.string(), vehicleName: z.string(), title: z.string(), severity: openEnum(VEHICLE_ISSUE_SEVERITIES), status: openEnum(VEHICLE_ISSUE_STATUSES), path: z.string() })),
});
export type VehiclesOverview = z.infer<typeof vehiclesOverviewSchema>;

export const costEntrySchema = z.object({
  /** Tipo de entidad (`refuel`, `serviceRecord`…) e identificador del registro; en `ALLOCATED`, `expense` y el gasto. */
  entityType: z.string(),
  entityId: z.string(),
  category: openEnum(VEHICLE_COST_CATEGORIES),
  date: z.string(),
  title: z.string(),
  amountCents: z.number().int(),
  path: z.string(),
});
export type CostEntry = z.infer<typeof costEntrySchema>;
export const costBreakdownSchema = z.object({
  from: z.string().nullable(),
  to: z.string().nullable(),
  currency: z.string(),
  /** Suma exacta de `categories`, de `months` y, si no están cortadas, de `entries`. */
  totalCents: z.number().int(),
  /** Solo las que tienen algo, de mayor a menor. */
  categories: z.array(z.object({ category: openEnum(VEHICLE_COST_CATEGORIES), totalCents: z.number().int(), count: z.number().int() })),
  /** "YYYY-MM", del más antiguo al más reciente. */
  months: z.array(z.object({ month: z.string(), totalCents: z.number().int() })),
  /** Los registros, del más reciente al más antiguo. */
  entries: z.array(costEntrySchema),
  truncated: z.boolean(),
});
export type CostBreakdown = z.infer<typeof costBreakdownSchema>;
/** Sin fechas, los últimos 12 meses hasta hoy; `all=true`, todo el historial. */
export const costBreakdownInputSchema = rangeInputSchema.extend({ all: queryBoolean.optional() });

/** Borrado definitivo (RF-VEH-05): hay que escribir su nombre. */
export const removeVehicleSchema = z.object({
  confirmName: z.string().max(200),
  /** Sin él o con `false`, los gastos que creó se conservan en Gastos; `true` los borra, salvo los ya liquidados. */
  deleteExpenses: z.boolean().optional(),
});

/** Coste total de propiedad (RF-VEH-40; `domain/tco.ts`). */
export const tcoInputSchema = z.object({ /** Por defecto, sí (RF-VEH-28 b). */ includeFines: queryBoolean.optional() });
export const tcoSchema = z.object({
  /** Día de la compra: desde él se suma. `null`: no se sabe y se suma todo. */
  from: z.string().nullable(),
  /** Hoy, o el día de la venta o la baja. */
  to: z.string(),
  currency: z.string(),
  purchasePriceCents: z.number().int().nullable(),
  /** El de venta o el estimado, según `depreciationBasis`. */
  currentValueCents: z.number().int().nullable(),
  depreciationBasis: openEnum(["SALE", "ESTIMATE"]).nullable(),
  /** `null`: falta el precio de compra o cuánto vale ahora, y el total son solo costes de uso. Negativa si ha ganado valor. */
  depreciationCents: z.number().int().nullable(),
  /** Suma exacta de `categories` y de los registros de `costs.get` en el mismo periodo. */
  usageCents: z.number().int(),
  totalCents: z.number().int(),
  categories: z.array(z.object({ category: openEnum(VEHICLE_COST_CATEGORIES), totalCents: z.number().int(), count: z.number().int() })),
  distanceKm: z.number().int().nullable(),
  months: z.number().int().nullable(),
  /** Milésimas de moneda por kilómetro: 0,324 €/km → 324. */
  costMillisPerKm: z.number().int().nullable(),
  costCentsPerMonth: z.number().int().nullable(),
});
export type VehicleTco = z.infer<typeof tcoSchema>;

/** Historial unificado (apartado 5), del más reciente al más antiguo. */
export const timelineItemSchema = z.object({
  kind: openEnum(TIMELINE_KINDS),
  id: z.string(),
  /** Infracción, pago o vencimiento, según lo que sea; un impuesto pendiente no sale hasta que se paga. */
  date: z.string(),
  /** Ya traducido. */
  title: z.string(),
  subtitle: z.string().nullable(),
  amountCents: z.number().int().nullable(),
  odometerKm: z.number().int().nullable(),
  path: z.string(),
});
export type TimelineItem = z.infer<typeof timelineItemSchema>;
export const timelineInputSchema = z.object({ kind: z.enum(TIMELINE_KINDS).optional() });

export const EXPORT_CSV_MIME = "text/csv;charset=utf-8";
export const exportVehicleInputSchema = z.object({ kind: z.enum(["refuels", "costs"]) });
/** El fichero, siempre como descarga y sin caché. */
export const exportVehicleOutputSchema = z.object({
  headers: z.object({ "content-disposition": z.string(), "cache-control": z.literal("no-store"), "x-content-type-options": z.literal("nosniff") }),
  body: z.file().mime([EXPORT_CSV_MIME]),
});

export const locatedEntitySchema = z.object({ vehicleId: z.string(), path: z.string() });

// ---------------------------------------------------------------------------------------
// Eventos (apartado 9.1). Sin nombres, matrículas ni importes.

const vehicleRef = { vehicleId: z.string() };
export const vehicleEventSchema = z.object(vehicleRef);
export const vehicleArchivedEventSchema = z.object({ ...vehicleRef, reason: z.enum(VEHICLE_ARCHIVE_REASONS).optional() });
export const odometerReadingEventSchema = z.object({ ...vehicleRef, readingId: z.string(), readingDate: z.string(), odometerKm: z.number().int(), source: z.enum(VEHICLE_ODOMETER_SOURCES) });
export const refuelRecordedEventSchema = z.object({ ...vehicleRef, refuelId: z.string(), energyKind: z.enum(VEHICLE_ENERGY_KINDS), quantityMilli: z.number().int() });
export const refuelEventSchema = z.object({ ...vehicleRef, refuelId: z.string() });
export const servicePlanEventSchema = z.object({ ...vehicleRef, servicePlanId: z.string() });
export const serviceRecordRecordedEventSchema = z.object({ ...vehicleRef, serviceRecordId: z.string(), kind: z.enum(VEHICLE_SERVICE_KINDS), servicePlanIds: z.array(z.string()) });
export const serviceRecordEventSchema = z.object({ ...vehicleRef, serviceRecordId: z.string() });
export const inspectionRecordedEventSchema = z.object({ ...vehicleRef, inspectionId: z.string(), result: z.enum(VEHICLE_INSPECTION_RESULTS) });
export const inspectionEventSchema = z.object({ ...vehicleRef, inspectionId: z.string() });
export const policyEventSchema = z.object({ ...vehicleRef, policyId: z.string() });
export const policyRenewedEventSchema = z.object({ ...vehicleRef, policyId: z.string(), previousPolicyId: z.string() });
export const vehicleDeletedEventSchema = z.object({ ...vehicleRef, name: z.string() });
export const issueReportedEventSchema = z.object({ ...vehicleRef, issueId: z.string(), severity: z.enum(VEHICLE_ISSUE_SEVERITIES) });
export const issueStatusEventSchema = z.object({ ...vehicleRef, issueId: z.string(), from: z.enum(VEHICLE_ISSUE_STATUSES), to: z.enum(VEHICLE_ISSUE_STATUSES) });
export const issueEventSchema = z.object({ ...vehicleRef, issueId: z.string() });
export const taxPaymentEventSchema = z.object({ ...vehicleRef, taxPaymentId: z.string(), year: z.number().int() });
export const fineEventSchema = z.object({ ...vehicleRef, fineId: z.string() });
export const fineStatusEventSchema = z.object({ ...vehicleRef, fineId: z.string(), from: z.enum(VEHICLE_FINE_STATUSES), to: z.enum(VEHICLE_FINE_STATUSES) });
export const otherCostEventSchema = z.object({ ...vehicleRef, otherCostId: z.string(), kind: z.enum(VEHICLE_OTHER_COST_KINDS) });
