import { z } from "zod";
import { isPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { openEnum } from "@fogarr/core/lib/open-enum";
import { MAX_CARE_TIMES } from "./care-schedule";
import {
  DUE_STATUSES,
  PET_CARE_ASSIGNMENTS,
  PET_CARE_LOG_STATUSES,
  PET_CARE_PLAN_KINDS,
  PET_CARE_TASK_KINDS,
  PET_COST_ORIGINS,
  PET_DEWORMING_TYPES,
  PET_DOSE_STATUSES,
  PET_FOOD_TYPES,
  PET_INSURANCE_TYPES,
  PET_INTERVAL_UNITS,
  PET_MEDICATION_SCHEDULES,
  PET_MEDICATION_STATUSES,
  PET_PAYMENT_FREQUENCIES,
  PET_POLICY_STATUSES,
  PET_RESTOCK_MODES,
  PET_ROTATION_MODES,
  PET_SERVICE_KINDS,
  PET_SEXES,
  PET_STATUSES,
  PET_SUPPLY_CATEGORIES,
  PET_SUPPLY_UNITS,
  PET_VISIT_REASONS,
  PET_VISIT_STATUSES,
  TIMELINE_KINDS,
  TODAY_KINDS,
  TODAY_STATUSES,
  UPCOMING_KINDS,
} from "./enums";
import { MAX_DOSE_TIMES } from "./medication-schedule";
import { PET_SPECIES } from "./species";

export * from "./enums";

// Esquemas de entrada y salida de «Mascotas» (docs/spec/04-mascotas.md, apartados 4 y 5). Los servicios
// devuelven ESTOS tipos, nunca filas. Las entradas rechazan aquí lo que no tiene forma; lo que depende
// de otros datos lo comprueba el servicio. Los que llevan dentro un esquema del contrato del núcleo (el
// coste) están en `contract/schemas.ts`.

// ---------------------------------------------------------------------------------------
// Límites

/** Mascotas activas por hogar (RNF-MAS-13). */
export const MAX_ACTIVE_PETS = 50;
/** 2 toneladas: cabe un caballo. */
export const MAX_WEIGHT_GRAMS = 2_000_000;
export const MAX_ATTACHMENTS = 20;
export const MAX_ASSIGNEES = 50;

// ---------------------------------------------------------------------------------------
// Piezas

export const idSchema = z.string().min(1).max(64);
const NUL = String.fromCharCode(0);
export const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !value.includes(NUL), "Carácter no válido");
/** Texto opcional que se puede vaciar con `null`. */
export const optionalText = (max: number) => text(max).nullable().optional();
export const plainDateSchema = z.string().refine((value) => isPlainDate(value) && value >= "1900-01-01" && value <= "2199-12-31", "Fecha no válida (YYYY-MM-DD, de 1900 a 2199)") as unknown as z.ZodType<PlainDate, PlainDate>;
export const optionalDate = plainDateSchema.nullable().optional();
export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Hora no válida (HH:MM)");
const instantSchema = z.iso.datetime({ offset: true });
export const optionalId = idSchema.nullable().optional();
export const centsSchema = z.number().int().min(0).max(2_147_483_647);
const weightGramsSchema = z.number().int().min(1).max(MAX_WEIGHT_GRAMS);
export const queryBoolean = z.union([z.boolean(), z.enum(["true", "false"])]).transform((value) => value === true || value === "true");
export const attachmentIds = z.array(idSchema).max(MAX_ATTACHMENTS).optional();
const uniqueTimes = (max: number) => z.array(timeSchema).max(max).refine((times) => new Set(times).size === times.length, "Hay una hora repetida");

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

/** Lo que recoge `<CostField>`. El importe NO se guarda en el módulo: vive en `core_cost`. */
export const costInputSchema = z.object({
  amountCents: centsSchema,
  /** Por defecto, la fecha del registro. */
  date: plainDateSchema.optional(),
  paidByMemberId: idSchema.optional(),
  /** Sin él, lo que digan los ajustes del módulo (por defecto, sí). */
  createExpense: z.boolean().optional(),
});
export type CostInput = z.infer<typeof costInputSchema>;

export const deletedSchema = z.object({ id: z.string(), deleted: z.literal(true) });
export type Deleted = z.infer<typeof deletedSchema>;
/** Borrar un registro con coste: `false` conserva su gasto. */
export const removeCostableSchema = z.object({ deleteExpense: queryBoolean.optional() });

/** Quién lo creó y qué puede hacer con él quien mira. */
/** Los documentos del archivador que se borran con el registro, los pueda leer o no quien mira; 0 si no puede borrarlo. */
const removable = { documentCount: z.number().int() };
const audit = { createdByMemberId: z.string().nullable(), createdAt: z.string(), updatedAt: z.string(), canUpdate: z.boolean(), canDelete: z.boolean() };
export const petIdFilterSchema = z.object({ petId: idSchema.optional() });

// ---------------------------------------------------------------------------------------
// Próximos cuidados (RF-MAS-120)

export const upcomingItemSchema = z.object({
  /** Estable: identifica la fila en los clientes. */
  id: z.string(),
  kind: openEnum(UPCOMING_KINDS),
  /** `null`: de todas (un suministro compartido, una póliza de varias). */
  petId: z.string().nullable(),
  petName: z.string().nullable(),
  /** Ya traducido, sin el nombre de la mascota: «Antirrábica», «Veterinario». */
  title: z.string(),
  status: openEnum(DUE_STATUSES),
  dueDate: z.string(),
  /** Solo una visita con hora: instante. */
  dueAt: z.string().nullable(),
  /** «Obligatoria en mi zona», decidido por el hogar (RF-MAS-33). */
  isRequired: z.boolean(),
  /** Relativa a `/h/{householdId}`. */
  path: z.string(),
});
export type UpcomingItem = z.infer<typeof upcomingItemSchema>;
export const upcomingInputSchema = petIdFilterSchema.extend({ days: z.coerce.number().int().min(1).max(366).optional() });
/** Lo vencido y lo que vence en `days` días (por defecto, 30); vencidos primero y, entre ellos, los obligatorios. */
export const upcomingListSchema = z.object({ items: z.array(upcomingItemSchema) });

// ---------------------------------------------------------------------------------------
// Mascotas

/** Ficha resumida de una mascota. */
export const petSchema = z.object({
  id: z.string(),
  name: z.string(),
  speciesKey: z.string(),
  speciesCustom: z.string().nullable(),
  /** Ya traducido; con `other`, lo que escribió el hogar. */
  speciesName: z.string(),
  breed: z.string().nullable(),
  sex: openEnum(PET_SEXES),
  status: openEnum(PET_STATUSES),
  statusDate: z.string().nullable(),
  /** Fecha civil "YYYY-MM-DD". */
  birthDate: z.string().nullable(),
  isBirthDateApproximate: z.boolean(),
  photoAttachmentId: z.string().nullable(),
  /** Último pesaje. */
  weightGrams: z.number().int().nullable(),
  weighedOn: z.string().nullable(),
  /** Lo más urgente; `null` si no hay nada pendiente. */
  nextCare: upcomingItemSchema.nullable(),
  overdueCount: z.number().int(),
  /** Falta el microchip y los ajustes del hogar lo piden para su especie (RF-MAS-04 c). */
  missingIdentification: z.boolean(),
});
export type Pet = z.infer<typeof petSchema>;

/** Medicación en curso, como sale en la ficha. */
export const activeMedicationSchema = z.object({ id: z.string(), name: z.string(), dose: z.string().nullable(), status: openEnum(PET_MEDICATION_STATUSES), nextDoseAt: z.string().nullable(), unconfirmedCount: z.number().int() });

export const petDetailSchema = petSchema.extend({
  isNeutered: z.boolean().nullable(),
  arrivalDate: z.string().nullable(),
  description: z.string().nullable(),
  microchipNumber: z.string().nullable(),
  microchipDate: z.string().nullable(),
  microchipLocation: z.string().nullable(),
  passportNumber: z.string().nullable(),
  registryName: z.string().nullable(),
  registryNumber: z.string().nullable(),
  allergies: z.string().nullable(),
  chronicConditions: z.string().nullable(),
  notes: z.string().nullable(),
  primaryCarerMemberId: z.string().nullable(),
  primaryVetContactId: z.string().nullable(),
  primaryVetContact: contactRefSchema.nullable(),
  /** Los de los próximos 30 días y los vencidos. */
  upcoming: z.array(upcomingItemSchema),
  activeMedications: z.array(activeMedicationSchema),
  /** Documentos del archivador a los que enlaza la cabecera (RF-MAS-82). */
  passportDocumentId: z.string().nullable(),
  healthBookletDocumentId: z.string().nullable(),
  ...audit,
  ...removable,
  /** Los de los gastos que se borrarían si se pide. */
  expenseDocumentCount: z.number().int(),
});
export type PetDetail = z.infer<typeof petDetailSchema>;

export const petListInputSchema = z.object({
  /** Por defecto, `ACTIVE` (y `LOST`, que sigue siendo de casa). `FORMER`: fallecidas y cedidas. */
  scope: z.enum(["CURRENT", "FORMER", "ALL"]).optional(),
});

const petFields = {
  name: text(60),
  speciesKey: z.enum(PET_SPECIES),
  /** Obligatorio con `other`. */
  speciesCustom: optionalText(60),
  breed: optionalText(80),
  sex: z.enum(PET_SEXES),
  isNeutered: z.boolean().nullable(),
  birthDate: optionalDate,
  isBirthDateApproximate: z.boolean(),
  arrivalDate: optionalDate,
  description: optionalText(500),
  microchipNumber: optionalText(40),
  microchipDate: optionalDate,
  microchipLocation: optionalText(80),
  passportNumber: optionalText(60),
  registryName: optionalText(120),
  registryNumber: optionalText(60),
  allergies: optionalText(1_000),
  chronicConditions: optionalText(1_000),
  notes: optionalText(5_000),
  primaryCarerMemberId: optionalId,
  primaryVetContactId: optionalId,
  /** `null` quita la foto. */
  photoAttachmentId: optionalId,
};
const { name: petName, speciesKey, ...petOptional } = petFields;
const petOptionalSchema = z.object(petOptional).partial();
export const createPetSchema = petOptionalSchema.extend({ name: petName, speciesKey });
export type CreatePetInput = z.infer<typeof createPetSchema>;
export const updatePetSchema = z.object(petFields).partial();
export type UpdatePetInput = z.infer<typeof updatePetSchema>;
export const setPetStatusSchema = z.object({ status: z.enum(PET_STATUSES), statusDate: plainDateSchema.optional() });
export type SetPetStatusInput = z.infer<typeof setPetStatusSchema>;

// ---------------------------------------------------------------------------------------
// Peso (RF-MAS-06)

export const weightEntrySchema = z.object({
  id: z.string(),
  petId: z.string(),
  measuredOn: z.string(),
  weightGrams: z.number().int(),
  /** Diferencia con el pesaje anterior; `null` en el primero. */
  changeGrams: z.number().int().nullable(),
  /** Tomado en una visita: se cambia allí. */
  visitId: z.string().nullable(),
  notes: z.string().nullable(),
  recordedByMemberId: z.string().nullable(),
  createdAt: z.string(),
  canDelete: z.boolean(),
});
export type WeightEntry = z.infer<typeof weightEntrySchema>;
export const createWeightSchema = z.object({ petId: idSchema, weightGrams: weightGramsSchema, measuredOn: plainDateSchema.optional(), notes: optionalText(500) });
export type CreateWeightInput = z.infer<typeof createWeightSchema>;

// ---------------------------------------------------------------------------------------
// Pautas preventivas (RF-MAS-30 a RF-MAS-34)

export const carePlanSchema = z.object({
  id: z.string(),
  petId: z.string(),
  kind: openEnum(PET_CARE_PLAN_KINDS),
  name: z.string(),
  templateKey: z.string().nullable(),
  intervalValue: z.number().int(),
  intervalUnit: openEnum(PET_INTERVAL_UNITS),
  isRequired: z.boolean(),
  /** Última vez de verdad: la del registro más reciente o la indicada a mano. */
  lastDoneOn: z.string().nullable(),
  baselineDoneOn: z.string().nullable(),
  nextDueDate: z.string().nullable(),
  /** La próxima fecha la puso alguien a mano. */
  isDueDateManual: z.boolean(),
  /** `null` si está desactivada o sin próxima fecha. */
  status: openEnum(DUE_STATUSES).nullable(),
  leadTimeDays: z.array(z.number().int()),
  isActive: z.boolean(),
  notes: z.string().nullable(),
  ...audit,
});
export type CarePlan = z.infer<typeof carePlanSchema>;
const leadTimeDays = z.array(z.number().int().min(0).max(366)).max(5);
const carePlanFields = {
  kind: z.enum(PET_CARE_PLAN_KINDS),
  name: text(100),
  intervalValue: z.number().int().min(1).max(999),
  intervalUnit: z.enum(PET_INTERVAL_UNITS),
  isRequired: z.boolean(),
  /** «La última vez fue el…», sin registro. */
  baselineDoneOn: plainDateSchema.nullable(),
  /** Próxima fecha a mano: manda hasta el siguiente registro. `null`: vuelve a calcularse. */
  nextDueDate: plainDateSchema.nullable(),
  leadTimeDays,
  notes: text(2_000).nullable(),
};
export const createCarePlanSchema = z.object({
  petId: idSchema,
  ...carePlanFields,
  isRequired: carePlanFields.isRequired.optional(),
  baselineDoneOn: carePlanFields.baselineDoneOn.optional(),
  nextDueDate: carePlanFields.nextDueDate.optional(),
  leadTimeDays: leadTimeDays.optional(),
  notes: carePlanFields.notes.optional(),
  templateKey: z.string().min(1).max(60).optional(),
});
export type CreateCarePlanInput = z.infer<typeof createCarePlanSchema>;
export const updateCarePlanSchema = z.object({ ...carePlanFields, isActive: z.boolean() }).partial();
export type UpdateCarePlanInput = z.infer<typeof updateCarePlanSchema>;
export const carePlanTemplateSchema = z.object({ key: z.string(), name: z.string(), kind: openEnum(PET_CARE_PLAN_KINDS), intervalValue: z.number().int(), intervalUnit: openEnum(PET_INTERVAL_UNITS) });

/** Lo que un registro deja en su pauta. */
const plan = { carePlanId: z.string().nullable(), carePlanName: z.string().nullable() };

// ---------------------------------------------------------------------------------------
// Vacunas y desparasitaciones (RF-MAS-20 y RF-MAS-21)

const healthRecord = { visitId: z.string().nullable(), contactId: z.string().nullable(), contact: contactRefSchema.nullable(), notes: z.string().nullable(), ...plan, ...audit };
export const vaccinationSchema = z.object({
  id: z.string(),
  petId: z.string(),
  administeredOn: z.string(),
  name: z.string(),
  targets: z.array(z.string()),
  productName: z.string().nullable(),
  manufacturer: z.string().nullable(),
  batchNumber: z.string().nullable(),
  validUntilDate: z.string().nullable(),
  administeredBy: z.string().nullable(),
  photoAttachmentIds: z.array(z.string()),
  ...healthRecord,
  ...removable,
});
export type Vaccination = z.infer<typeof vaccinationSchema>;
const vaccinationFields = {
  name: text(120),
  administeredOn: plainDateSchema,
  targets: z.array(text(60)).max(20),
  productName: optionalText(120),
  manufacturer: optionalText(120),
  batchNumber: optionalText(60),
  validUntilDate: optionalDate,
  carePlanId: optionalId,
  visitId: optionalId,
  contactId: optionalId,
  administeredBy: optionalText(120),
  notes: optionalText(2_000),
  photoAttachmentIds: attachmentIds,
};
export const updateVaccinationSchema = z.object(vaccinationFields).partial();
export type UpdateVaccinationInput = z.infer<typeof updateVaccinationSchema>;
/** `administeredOn`, por defecto hoy. */
export const createVaccinationSchema = updateVaccinationSchema.extend({ petId: idSchema, name: vaccinationFields.name });
export type CreateVaccinationInput = z.infer<typeof createVaccinationSchema>;

export const dewormingSchema = z.object({
  id: z.string(),
  petId: z.string(),
  administeredOn: z.string(),
  type: openEnum(PET_DEWORMING_TYPES),
  productName: z.string().nullable(),
  form: z.string().nullable(),
  weightGrams: z.number().int().nullable(),
  protectedUntilDate: z.string().nullable(),
  ...healthRecord,
});
export type Deworming = z.infer<typeof dewormingSchema>;
const dewormingFields = {
  type: z.enum(PET_DEWORMING_TYPES),
  administeredOn: plainDateSchema,
  productName: optionalText(120),
  form: optionalText(60),
  weightGrams: weightGramsSchema.nullable().optional(),
  protectedUntilDate: optionalDate,
  carePlanId: optionalId,
  visitId: optionalId,
  contactId: optionalId,
  notes: optionalText(2_000),
};
export const updateDewormingSchema = z.object(dewormingFields).partial();
export type UpdateDewormingInput = z.infer<typeof updateDewormingSchema>;
export const createDewormingSchema = updateDewormingSchema.extend({ petId: idSchema, type: dewormingFields.type });
export type CreateDewormingInput = z.infer<typeof createDewormingSchema>;

// ---------------------------------------------------------------------------------------
// Medicación (RF-MAS-40 a RF-MAS-46)

export const medicationDoseSchema = z.object({
  id: z.string(),
  medicationId: z.string(),
  petId: z.string(),
  /** `null`: toma no programada. */
  scheduledAt: z.string().nullable(),
  status: openEnum(PET_DOSE_STATUSES),
  loggedAt: z.string(),
  loggedByMemberId: z.string().nullable(),
  notes: z.string().nullable(),
  /** Deshacer: la propia o, de `MEMBER` en adelante, cualquiera. */
  canUndo: z.boolean(),
});
export type MedicationDose = z.infer<typeof medicationDoseSchema>;
/** Toma que nadie marcó (RF-MAS-46): no tiene fila; se identifica por su medicación y su hora. */
export const unconfirmedDoseSchema = z.object({ medicationId: z.string(), medicationName: z.string(), dose: z.string().nullable(), petId: z.string(), petName: z.string(), scheduledAt: z.string() });
export type UnconfirmedDose = z.infer<typeof unconfirmedDoseSchema>;

export const medicationSchema = z.object({
  id: z.string(),
  petId: z.string(),
  petName: z.string(),
  name: z.string(),
  reason: z.string().nullable(),
  dose: z.string().nullable(),
  route: z.string().nullable(),
  schedule: openEnum(PET_MEDICATION_SCHEDULES),
  timesOfDay: z.array(z.string()),
  intervalHours: z.number().int().nullable(),
  intervalDays: z.number().int().nullable(),
  startDate: z.string(),
  firstDoseAt: z.string().nullable(),
  endDate: z.string().nullable(),
  withFood: z.boolean().nullable(),
  instructions: z.string().nullable(),
  status: openEnum(PET_MEDICATION_STATUSES),
  visitId: z.string().nullable(),
  /** La próxima con aviso; `null` si no hay ninguna. */
  nextDoseAt: z.string().nullable(),
  unconfirmedCount: z.number().int(),
  ...audit,
});
export type Medication = z.infer<typeof medicationSchema>;
/** Cumplimiento (RF-MAS-44): las sin confirmar no cuentan como dadas ni como omitidas. */
export const adherenceSchema = z.object({ given: z.number().int(), skipped: z.number().int(), unconfirmed: z.number().int(), planned: z.number().int() });

const medicationFields = {
  name: text(120),
  reason: optionalText(500),
  /** Texto de quien lo escribe: fogarr no calcula dosis. */
  dose: optionalText(120),
  route: optionalText(60),
  schedule: z.enum(PET_MEDICATION_SCHEDULES),
  timesOfDay: uniqueTimes(MAX_DOSE_TIMES),
  intervalHours: z.number().int().min(1).max(720).nullable(),
  intervalDays: z.number().int().min(1).max(366).nullable(),
  startDate: plainDateSchema,
  /** Hora de pared de la primera toma en las pautas por intervalo; su día es `startDate`. */
  firstDoseTime: timeSchema.nullable(),
  endDate: optionalDate,
  withFood: z.boolean().nullable(),
  instructions: optionalText(2_000),
  visitId: optionalId,
};
/** Cambiar la pauta conserva lo ya marcado y las tomas sin confirmar. */
export const updateMedicationSchema = z.object(medicationFields).partial();
export type UpdateMedicationInput = z.infer<typeof updateMedicationSchema>;
export const createMedicationSchema = updateMedicationSchema.extend({ petId: idSchema, name: medicationFields.name, schedule: medicationFields.schedule });
export type CreateMedicationInput = z.infer<typeof createMedicationSchema>;
export const medicationListInputSchema = petIdFilterSchema.extend({ status: z.enum(PET_MEDICATION_STATUSES).optional() });

/**
 * Marcar una toma. Es una operación de INTENCIÓN: si esa toma ya está marcada devuelve la que hay, con
 * quien la marcó, y no cambia nada (RF-MAS-42 b).
 */
export const logDoseSchema = z.object({
  id: idSchema.optional(),
  medicationId: idSchema,
  scheduledAt: instantSchema.nullable().optional(),
  status: z.enum(PET_DOSE_STATUSES),
  /** Hora real; por defecto, ahora. */
  loggedAt: instantSchema.optional(),
  notes: optionalText(500),
});
export type LogDoseInput = z.infer<typeof logDoseSchema>;
/** `alreadyLogged`: la había marcado otra petición antes que ésta. */
export const doseLoggedSchema = medicationDoseSchema.extend({ alreadyLogged: z.boolean() });

// ---------------------------------------------------------------------------------------
// Visitas (RF-MAS-50 a RF-MAS-52)

export const vetVisitSchema = z.object({
  id: z.string(),
  petId: z.string(),
  petName: z.string(),
  status: openEnum(PET_VISIT_STATUSES),
  visitDate: z.string(),
  /** Hora de la cita: instante y hora de pared en la zona del hogar. */
  startsAt: z.string().nullable(),
  startTime: z.string().nullable(),
  reason: openEnum(PET_VISIT_REASONS),
  reasonText: z.string().nullable(),
  contactId: z.string().nullable(),
  contact: contactRefSchema.nullable(),
  vetName: z.string().nullable(),
  diagnosis: z.string().nullable(),
  notes: z.string().nullable(),
  followUpDate: z.string().nullable(),
  ...plan,
  weightGrams: z.number().int().nullable(),
  /** Informes y analíticas (nunca pasan a Gastos) y facturas (sí). */
  documentAttachmentIds: z.array(z.string()),
  invoiceAttachmentIds: z.array(z.string()),
  ...audit,
  ...removable,
});
export type VetVisit = z.infer<typeof vetVisitSchema>;
const visitFields = {
  visitDate: plainDateSchema,
  startTime: timeSchema.nullable(),
  reason: z.enum(PET_VISIT_REASONS),
  reasonText: optionalText(300),
  contactId: optionalId,
  vetName: optionalText(120),
  diagnosis: optionalText(5_000),
  notes: optionalText(5_000),
  followUpDate: optionalDate,
  carePlanId: optionalId,
  /** El pesaje de la visita (uno). `null` lo quita. */
  weightGrams: weightGramsSchema.nullable(),
  documentAttachmentIds: attachmentIds,
  invoiceAttachmentIds: attachmentIds,
  /** `null` quita el coste y su gasto. */
  cost: costInputSchema.nullable(),
};
export const updateVisitSchema = z.object(visitFields).partial();
export type UpdateVisitInput = z.infer<typeof updateVisitSchema>;
/** Peso, diagnóstico y coste, solo en una hecha. */
export const createVisitSchema = updateVisitSchema.extend({ petId: idSchema, visitDate: visitFields.visitDate, status: z.enum(["SCHEDULED", "COMPLETED"]) });
export type CreateVisitInput = z.infer<typeof createVisitSchema>;
export const visitListInputSchema = petIdFilterSchema.extend({ status: z.enum(PET_VISIT_STATUSES).optional() });

// ---------------------------------------------------------------------------------------
// Cartilla (RF-MAS-22)

export const timelineInputSchema = z.object({
  /** Tipos separados por comas; sin él, todos. */
  kinds: z.string().max(100).optional(),
});
export const timelineItemSchema = z.object({
  id: z.string(),
  kind: openEnum(TIMELINE_KINDS),
  date: z.string(),
  title: z.string(),
  subtitle: z.string().nullable(),
  /** El de la visita o la medicación; `null` en lo demás. */
  status: z.string().nullable(),
  attachmentCount: z.number().int(),
  path: z.string(),
});
export type TimelineItem = z.infer<typeof timelineItemSchema>;

// ---------------------------------------------------------------------------------------
// Rutinas (RF-MAS-100 a RF-MAS-105)

export const careRotationSchema = z.object({ mode: openEnum(PET_ROTATION_MODES), anchorDate: z.string(), memberIds: z.array(z.string()) });
export const careTaskSchema = z.object({
  id: z.string(),
  /** `null`: todas las mascotas. */
  petId: z.string().nullable(),
  petName: z.string().nullable(),
  kind: openEnum(PET_CARE_TASK_KINDS),
  title: z.string(),
  daysOfWeek: z.array(z.number().int()),
  timesOfDay: z.array(z.string()),
  assignment: openEnum(PET_CARE_ASSIGNMENTS),
  /** Con `FIXED`. */
  assigneeMemberIds: z.array(z.string()),
  /** Con `ROTATION`: a quién le toca cada día sale de `assigneeFor` de `@fogarr/core/lib/rotation`. */
  rotation: careRotationSchema.nullable(),
  notifyAfterMinutes: z.number().int().nullable(),
  showInCalendar: z.boolean(),
  isActive: z.boolean(),
  ...audit,
});
export type CareTask = z.infer<typeof careTaskSchema>;
const careTaskFields = {
  petId: idSchema.nullable(),
  kind: z.enum(PET_CARE_TASK_KINDS),
  title: text(100),
  daysOfWeek: z.array(z.number().int().min(1).max(7)).min(1).max(7).refine((days) => new Set(days).size === days.length, "Hay un día repetido"),
  timesOfDay: uniqueTimes(MAX_CARE_TIMES).refine((times) => times.length > 0, "Falta al menos una hora"),
  assignment: z.enum(PET_CARE_ASSIGNMENTS),
  assigneeMemberIds: z.array(idSchema).max(MAX_ASSIGNEES),
  rotation: z.object({ mode: z.enum(PET_ROTATION_MODES), anchorDate: plainDateSchema, memberIds: z.array(idSchema).min(1).max(MAX_ASSIGNEES) }).nullable(),
  notifyAfterMinutes: z.number().int().min(5).max(1_440).nullable(),
  showInCalendar: z.boolean(),
  isActive: z.boolean(),
};
export const updateCareTaskSchema = z.object(careTaskFields).partial();
export type UpdateCareTaskInput = z.infer<typeof updateCareTaskSchema>;
export const createCareTaskSchema = updateCareTaskSchema.omit({ isActive: true }).extend({ kind: careTaskFields.kind, title: careTaskFields.title, daysOfWeek: careTaskFields.daysOfWeek, timesOfDay: careTaskFields.timesOfDay });
export type CreateCareTaskInput = z.infer<typeof createCareTaskSchema>;

export const careLogSchema = z.object({
  id: z.string(),
  petId: z.string().nullable(),
  careTaskId: z.string().nullable(),
  kind: openEnum(PET_CARE_TASK_KINDS),
  title: z.string().nullable(),
  forDate: z.string(),
  slot: z.string().nullable(),
  status: openEnum(PET_CARE_LOG_STATUSES),
  loggedAt: z.string(),
  loggedByMemberId: z.string().nullable(),
  notes: z.string().nullable(),
  canUndo: z.boolean(),
});
export type CareLog = z.infer<typeof careLogSchema>;
/**
 * Marcar una rutina (`careTaskId`, `forDate` y `slot`) o apuntar un cuidado suelto (`kind`). De INTENCIÓN,
 * como las tomas: si esa ocurrencia ya está marcada, devuelve la que hay.
 */
export const logCareSchema = z.object({
  id: idSchema.optional(),
  careTaskId: idSchema.optional(),
  petId: optionalId,
  /** Obligatorio en un cuidado suelto; en una rutina, el suyo. */
  kind: z.enum(PET_CARE_TASK_KINDS).optional(),
  title: optionalText(100),
  /** Por defecto, hoy. */
  forDate: plainDateSchema.optional(),
  slot: timeSchema.optional(),
  status: z.enum(PET_CARE_LOG_STATUSES),
  loggedAt: instantSchema.optional(),
  notes: optionalText(500),
});
export type LogCareInput = z.infer<typeof logCareSchema>;
export const careLoggedSchema = careLogSchema.extend({ alreadyLogged: z.boolean() });

// ---------------------------------------------------------------------------------------
// «Hoy» (RF-MAS-102 y RF-MAS-46)

export const todayInputSchema = z.object({ date: plainDateSchema.optional(), petId: idSchema.optional() });
export const todayItemSchema = z.object({
  /** Estable: `dose:<medicación>:<instante>`, `routine:<rutina>:<fecha>:<hora>` o `extra:<registro>`. */
  id: z.string(),
  kind: openEnum(TODAY_KINDS),
  petId: z.string().nullable(),
  petName: z.string().nullable(),
  /** El medicamento, la rutina o el cuidado. */
  title: z.string(),
  /** Dosis de una toma. */
  detail: z.string().nullable(),
  careKind: openEnum(PET_CARE_TASK_KINDS).nullable(),
  medicationId: z.string().nullable(),
  careTaskId: z.string().nullable(),
  /** Hora de pared "HH:mm" en la zona del hogar. */
  time: z.string(),
  /** Instante previsto; `null` en un cuidado suelto. */
  scheduledAt: z.string().nullable(),
  /** A quién le toca; vacío, a cualquiera. */
  assigneeMemberIds: z.array(z.string()),
  status: openEnum(TODAY_STATUSES),
  /** Quién lo marcó y cuándo; `null` sin marcar. `id`: lo que se borra para deshacer. */
  log: z.object({ id: z.string(), loggedAt: z.string(), loggedByMemberId: z.string().nullable(), notes: z.string().nullable(), canUndo: z.boolean() }).nullable(),
});
export type TodayItem = z.infer<typeof todayItemSchema>;
export const todaySchema = z.object({
  date: z.string(),
  /** Por hora. */
  items: z.array(todayItemSchema),
  /** De cualquier día, de la más antigua a la más reciente; las de `date` salen aquí y no en `items`. */
  unconfirmedDoses: z.array(unconfirmedDoseSchema),
});
export type Today = z.infer<typeof todaySchema>;

export const medicationDetailSchema = medicationSchema.extend({ today: z.array(todayItemSchema), unconfirmedDoses: z.array(unconfirmedDoseSchema), adherence: adherenceSchema });
export type MedicationDetail = z.infer<typeof medicationDetailSchema>;

// ---------------------------------------------------------------------------------------
// Costes de una mascota (RF-MAS-113)

export const petCostsInputSchema = z.object({ from: plainDateSchema.optional(), to: plainDateSchema.optional() });
export const petCostsSchema = z.object({
  currency: z.string(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  /** Del rango pedido; sin rango, de siempre. */
  totalCents: z.number().int(),
  yearToDateCents: z.number().int(),
  last12MonthsCents: z.number().int(),
  /** Del rango pedido, sin los que valen 0. Suma `totalCents`. */
  byOrigin: z.array(z.object({ origin: openEnum(PET_COST_ORIGINS), amountCents: z.number().int() })),
});
export type PetCosts = z.infer<typeof petCostsSchema>;

/** Ruta canónica de un registro del que solo se conoce la referencia. */
export const locatedEntitySchema = z.object({ petId: z.string().nullable(), path: z.string() });

// ---------------------------------------------------------------------------------------
// Borrado definitivo (RF-MAS-09), copia de pautas (RF-MAS-35) y carga de historial (RF-MAS-24)

export const removePetSchema = z.object({
  /** El nombre de la mascota, tal cual. */
  confirmName: z.string().max(120),
  /** Sin él o con `false`, los gastos que creó se conservan en Gastos; `true` los borra, salvo los ya liquidados. */
  deleteExpenses: z.boolean().optional(),
});
export type RemovePetInput = z.infer<typeof removePetSchema>;

export const copyCarePlansSchema = z.object({ petId: idSchema, carePlanIds: z.array(idSchema).min(1).max(50) });
export type CopyCarePlansInput = z.infer<typeof copyCarePlansSchema>;

export const MAX_BULK_VACCINATIONS = 100;
export const bulkVaccinationsSchema = z.object({
  petId: idSchema,
  items: z.array(z.object({ administeredOn: plainDateSchema, name: text(120), productName: optionalText(120), batchNumber: optionalText(60), validUntilDate: optionalDate, carePlanId: optionalId })).min(1).max(MAX_BULK_VACCINATIONS),
});
export type BulkVaccinationsInput = z.infer<typeof bulkVaccinationsSchema>;

// ---------------------------------------------------------------------------------------
// Seguros (RF-MAS-70 a RF-MAS-72)

export const insurancePolicySchema = z.object({
  id: z.string(),
  insurerName: z.string(),
  insurerContactId: z.string().nullable(),
  insurerContact: contactRefSchema.nullable(),
  policyNumber: z.string().nullable(),
  type: openEnum(PET_INSURANCE_TYPES),
  startDate: z.string().nullable(),
  renewalDate: z.string().nullable(),
  /** Informativa: lo pagado es un servicio de tipo `INSURANCE_PREMIUM`. `null` sin `pets.cost.read`. */
  premiumCents: z.number().int().nullable(),
  paymentFrequency: openEnum(PET_PAYMENT_FREQUENCIES).nullable(),
  coverageLimitCents: z.number().int().nullable(),
  deductibleCents: z.number().int().nullable(),
  claimsPhone: z.string().nullable(),
  autoRenews: z.boolean(),
  status: openEnum(PET_POLICY_STATUSES),
  notes: z.string().nullable(),
  pets: z.array(z.object({ id: z.string(), name: z.string() })),
  /** Condiciones y recibos: nunca pasan a Gastos. */
  documentAttachmentIds: z.array(z.string()),
  ...audit,
  ...removable,
});
export type InsurancePolicy = z.infer<typeof insurancePolicySchema>;
const policyFields = {
  insurerName: text(120),
  insurerContactId: optionalId,
  policyNumber: optionalText(80),
  type: z.enum(PET_INSURANCE_TYPES),
  petIds: z.array(idSchema).min(1).max(MAX_ACTIVE_PETS),
  startDate: optionalDate,
  renewalDate: optionalDate,
  premiumCents: centsSchema.nullable(),
  paymentFrequency: z.enum(PET_PAYMENT_FREQUENCIES).nullable(),
  coverageLimitCents: centsSchema.nullable(),
  deductibleCents: centsSchema.nullable(),
  claimsPhone: optionalText(40),
  autoRenews: z.boolean(),
  status: z.enum(PET_POLICY_STATUSES),
  notes: optionalText(2000),
  documentAttachmentIds: attachmentIds,
};
export const updateInsurancePolicySchema = z.object(policyFields).partial();
export type UpdateInsurancePolicyInput = z.infer<typeof updateInsurancePolicySchema>;
export const createInsurancePolicySchema = updateInsurancePolicySchema.extend({ insurerName: policyFields.insurerName, type: policyFields.type, petIds: policyFields.petIds });
export type CreateInsurancePolicyInput = z.infer<typeof createInsurancePolicySchema>;
/** Renovada: sin fecha, un año más tarde que la que tenía. */
export const renewInsurancePolicySchema = z.object({ renewalDate: plainDateSchema.optional() });
export const insurancePolicyListInputSchema = petIdFilterSchema.extend({ status: z.enum(PET_POLICY_STATUSES).optional() });

// ---------------------------------------------------------------------------------------
// Dieta (RF-MAS-90)

export const dietSchema = z.object({
  id: z.string(),
  petId: z.string(),
  foodName: z.string(),
  brand: z.string().nullable(),
  foodType: openEnum(PET_FOOD_TYPES),
  dailyAmountGrams: z.number().int().nullable(),
  mealsPerDay: z.number().int().nullable(),
  mealTimes: z.array(z.string()),
  supplyId: z.string().nullable(),
  supplyName: z.string().nullable(),
  startDate: z.string(),
  /** `null`: la vigente. */
  endDate: z.string().nullable(),
  notes: z.string().nullable(),
  ...audit,
});
export type Diet = z.infer<typeof dietSchema>;
const dietFields = {
  foodName: text(120),
  brand: optionalText(80),
  foodType: z.enum(PET_FOOD_TYPES),
  dailyAmountGrams: z.number().int().min(1).max(100_000).nullable(),
  mealsPerDay: z.number().int().min(1).max(24).nullable(),
  mealTimes: uniqueTimes(12),
  supplyId: optionalId,
  startDate: plainDateSchema,
  endDate: optionalDate,
  notes: optionalText(2000),
};
export const updateDietSchema = z.object(dietFields).partial();
export type UpdateDietInput = z.infer<typeof updateDietSchema>;
/** Crear una cierra la vigente el día antes de que empiece la nueva. */
export const createDietSchema = updateDietSchema.omit({ endDate: true }).extend({ petId: idSchema, foodName: dietFields.foodName, foodType: dietFields.foodType });
export type CreateDietInput = z.infer<typeof createDietSchema>;

// ---------------------------------------------------------------------------------------
// Suministros y compras (RF-MAS-91 a RF-MAS-93)

export const supplySchema = z.object({
  id: z.string(),
  /** `null`: de todas las mascotas. */
  petId: z.string().nullable(),
  petName: z.string().nullable(),
  name: z.string(),
  brand: z.string().nullable(),
  category: openEnum(PET_SUPPLY_CATEGORIES),
  packageQuantity: z.number().int().nullable(),
  packageUnit: openEnum(PET_SUPPLY_UNITS),
  dailyConsumption: z.number().int().nullable(),
  restockMode: openEnum(PET_RESTOCK_MODES),
  restockIntervalDays: z.number().int().nullable(),
  leadDays: z.number().int(),
  lastPurchasedOn: z.string().nullable(),
  estimatedRunOutDate: z.string().nullable(),
  /** El día del aviso: el agotamiento menos `leadDays`. */
  restockOn: z.string().nullable(),
  /** `null` sin `pets.cost.read`. */
  usualPriceCents: z.number().int().nullable(),
  shopContactId: z.string().nullable(),
  shopContact: contactRefSchema.nullable(),
  isActive: z.boolean(),
  /** Propuesta a la lista de la compra que espera respuesta (RF-MAS-93). */
  pendingProposalId: z.string().nullable(),
  /** Listas está activo: se puede «Añadir a la lista». */
  canRequestRestock: z.boolean(),
  ...audit,
  ...removable,
  /** Los de los gastos que se borrarían si se pide. */
  expenseDocumentCount: z.number().int(),
});
export type Supply = z.infer<typeof supplySchema>;
const supplyFields = {
  petId: optionalId,
  name: text(120),
  brand: optionalText(80),
  category: z.enum(PET_SUPPLY_CATEGORIES),
  packageQuantity: z.number().int().min(1).max(100_000_000).nullable(),
  packageUnit: z.enum(PET_SUPPLY_UNITS),
  dailyConsumption: z.number().int().min(1).max(10_000_000).nullable(),
  restockMode: z.enum(PET_RESTOCK_MODES),
  restockIntervalDays: z.number().int().min(1).max(3650).nullable(),
  leadDays: z.number().int().min(0).max(365),
  usualPriceCents: centsSchema.nullable(),
  shopContactId: optionalId,
  isActive: z.boolean(),
};
export const updateSupplySchema = z.object(supplyFields).partial();
export type UpdateSupplyInput = z.infer<typeof updateSupplySchema>;
export const createSupplySchema = updateSupplySchema.omit({ isActive: true }).extend({ name: supplyFields.name, category: supplyFields.category, restockMode: supplyFields.restockMode, packageUnit: supplyFields.packageUnit });
export type CreateSupplyInput = z.infer<typeof createSupplySchema>;
export const supplyListInputSchema = petIdFilterSchema.extend({ includeInactive: queryBoolean.optional() });
/** Sin Listas activo, `available: false`. El cliente acepta después la propuesta con `core.listProposals.accept`. */
/** `created`: la propuesta es de esta petición; si no, ya esperaba respuesta. */
export const restockRequestedSchema = z.object({ available: z.boolean(), proposalId: z.string().nullable(), created: z.boolean() });

export const supplyPurchaseSchema = z.object({
  id: z.string(),
  supplyId: z.string(),
  supplyName: z.string(),
  petId: z.string().nullable(),
  purchasedOn: z.string(),
  packages: z.number().int(),
  notes: z.string().nullable(),
  receiptAttachmentIds: z.array(z.string()),
  ...audit,
  ...removable,
});
export type SupplyPurchase = z.infer<typeof supplyPurchaseSchema>;
/** `id`: el del formulario, para repetir el envío sin duplicar. */
export const createSupplyPurchaseSchema = z.object({ id: idSchema.optional(), supplyId: idSchema, purchasedOn: plainDateSchema.optional(), packages: z.number().int().min(1).max(1000).optional(), notes: optionalText(2000), receiptAttachmentIds: attachmentIds, cost: costInputSchema.nullable().optional() });
export type CreateSupplyPurchaseInput = z.infer<typeof createSupplyPurchaseSchema>;

// ---------------------------------------------------------------------------------------
// Servicios y otros gastos (RF-MAS-72 y RF-MAS-112)

export const serviceRecordSchema = z.object({
  id: z.string(),
  /** `null`: la prima de una póliza de varias mascotas, o una mascota borrada. */
  petId: z.string().nullable(),
  petName: z.string().nullable(),
  policyId: z.string().nullable(),
  kind: openEnum(PET_SERVICE_KINDS),
  title: z.string(),
  startDate: z.string(),
  endDate: z.string().nullable(),
  /** Día en que se canceló la reserva. */
  cancelledOn: z.string().nullable(),
  /** Es una reserva que aún no ha empezado y puedo cancelarla. */
  canCancel: z.boolean(),
  contactId: z.string().nullable(),
  contact: contactRefSchema.nullable(),
  notes: z.string().nullable(),
  receiptAttachmentIds: z.array(z.string()),
  ...audit,
  ...removable,
});
export type ServiceRecord = z.infer<typeof serviceRecordSchema>;
const serviceFields = {
  kind: z.enum(PET_SERVICE_KINDS),
  title: text(120),
  startDate: plainDateSchema,
  endDate: optionalDate,
  contactId: optionalId,
  notes: optionalText(2000),
  receiptAttachmentIds: attachmentIds,
  /** `null` quita el coste y su gasto. */
  cost: costInputSchema.nullable(),
};
export const updateServiceRecordSchema = z.object(serviceFields).partial();
export type UpdateServiceRecordInput = z.infer<typeof updateServiceRecordSchema>;
/**
 * Con `petId`, de esa mascota; sin él, solo la prima de una póliza (`policyId`). `startDate` futura: una reserva; su
 * coste lleva la fecha del PAGO, hoy si no se dice. `id`: el del formulario, para repetir el envío sin duplicar.
 */
export const createServiceRecordSchema = updateServiceRecordSchema.extend({ id: idSchema.optional(), petId: idSchema.optional(), policyId: idSchema.optional(), kind: serviceFields.kind, title: serviceFields.title });
export type CreateServiceRecordInput = z.infer<typeof createServiceRecordSchema>;
/** `refunded`: se devolvió lo pagado, así que se quitan el coste y su gasto. Sin él, se conservan. */
export const cancelServiceRecordSchema = z.object({ refunded: z.boolean().optional() });
export const serviceRecordListInputSchema = petIdFilterSchema.extend({ policyId: idSchema.optional() });

// ---------------------------------------------------------------------------------------
// Resumen de gasto del módulo (RF-MAS-114) e imprimibles (RF-MAS-23 y RF-MAS-122)

export const costSummarySchema = z.object({
  currency: z.string(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  totalCents: z.number().int(),
  /** Por mascota, la que más gasta primero. No se prorratea lo compartido. */
  pets: z.array(z.object({ petId: z.string(), petName: z.string(), amountCents: z.number().int() })),
  /** Suministros y pólizas sin mascota única. */
  sharedCents: z.number().int(),
  /** Mascotas y suministros ya borrados. */
  otherCents: z.number().int(),
});
export type CostSummary = z.infer<typeof costSummarySchema>;

/** Cartilla imprimible: identificación, vacunas, desparasitaciones y tratamientos vigentes. Sin costes. */
export const healthRecordSchema = z.object({
  pet: petDetailSchema,
  vaccinations: z.array(vaccinationSchema),
  dewormings: z.array(dewormingSchema),
  medications: z.array(medicationSchema),
  /** Hay más registros de los que caben. */
  truncated: z.boolean(),
});
export type HealthRecord = z.infer<typeof healthRecordSchema>;

/** Ficha para quien la cuida unos días. Sin costes; la medicación, solo con `pets.health.read`, y el seguro, con `pets.insurance.read`. */
export const careSheetSchema = z.object({
  pet: petDetailSchema,
  diet: dietSchema.nullable(),
  careTasks: z.array(careTaskSchema),
  medications: z.array(medicationSchema),
  insurance: z.array(z.object({ insurerName: z.string(), policyNumber: z.string().nullable(), claimsPhone: z.string().nullable() })),
});
export type CareSheet = z.infer<typeof careSheetSchema>;

// ---------------------------------------------------------------------------------------
// Eventos (apartado 9.1). Solo identificadores y fechas: ni nombres, ni productos, ni diagnósticos.

const petRef = { petId: z.string() };
export const petEventSchema = z.object(petRef);
export const petStatusEventSchema = z.object({ ...petRef, from: z.enum(PET_STATUSES), to: z.enum(PET_STATUSES) });
export const weightEventSchema = z.object({ ...petRef, weightEntryId: z.string(), weightGrams: z.number().int(), measuredOn: z.string() });
export const vaccinationEventSchema = z.object({ ...petRef, vaccinationId: z.string(), carePlanId: z.string().optional(), nextDueDate: z.string().optional() });
export const dewormingEventSchema = z.object({ ...petRef, dewormingId: z.string(), carePlanId: z.string().optional(), nextDueDate: z.string().optional() });
export const carePlanEventSchema = z.object({ ...petRef, carePlanId: z.string() });
export const medicationEventSchema = z.object({ ...petRef, medicationId: z.string() });
export const medicationDoseEventSchema = z.object({ ...petRef, medicationId: z.string(), doseId: z.string(), status: z.enum(PET_DOSE_STATUSES) });
export const visitEventSchema = z.object({ ...petRef, visitId: z.string(), visitDate: z.string() });
export const careTaskEventSchema = z.object({ careTaskId: z.string(), petId: z.string().optional() });
export const careLogEventSchema = z.object({ careLogId: z.string(), careTaskId: z.string().optional(), petId: z.string().optional(), status: z.enum(PET_CARE_LOG_STATUSES) });
export const insurancePolicyEventSchema = z.object({ policyId: z.string(), petIds: z.array(z.string()) });
export const supplyPurchaseEventSchema = z.object({ supplyId: z.string(), purchaseId: z.string(), petId: z.string().optional() });
export const petDeletedEventSchema = z.object(petRef);
