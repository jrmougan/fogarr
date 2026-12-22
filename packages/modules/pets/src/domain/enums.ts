/** Enumerados de «Mascotas» (docs/spec/04-mascotas.md, apartado 4.1). En la salida viajan como `openEnum`. */

export const PET_SEXES = ["MALE", "FEMALE", "UNKNOWN"] as const;
export type PetSex = (typeof PET_SEXES)[number];
export const PET_STATUSES = ["ACTIVE", "DECEASED", "REHOMED", "LOST"] as const;
export type PetStatus = (typeof PET_STATUSES)[number];

export const PET_INTERVAL_UNITS = ["DAY", "WEEK", "MONTH", "YEAR"] as const;
export type PetIntervalUnit = (typeof PET_INTERVAL_UNITS)[number];
export const PET_CARE_PLAN_KINDS = ["VACCINATION", "DEWORMING_INTERNAL", "DEWORMING_EXTERNAL", "CHECKUP", "OTHER"] as const;
export type PetCarePlanKind = (typeof PET_CARE_PLAN_KINDS)[number];
export const PET_DEWORMING_TYPES = ["INTERNAL", "EXTERNAL", "BOTH"] as const;
export type PetDewormingType = (typeof PET_DEWORMING_TYPES)[number];

export const PET_MEDICATION_SCHEDULES = ["DAILY_TIMES", "EVERY_N_HOURS", "EVERY_N_DAYS", "AS_NEEDED"] as const;
export type PetMedicationSchedule = (typeof PET_MEDICATION_SCHEDULES)[number];
export const PET_MEDICATION_STATUSES = ["ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"] as const;
export type PetMedicationStatus = (typeof PET_MEDICATION_STATUSES)[number];
export const PET_DOSE_STATUSES = ["GIVEN", "SKIPPED"] as const;
export type PetDoseStatus = (typeof PET_DOSE_STATUSES)[number];

export const PET_VISIT_STATUSES = ["SCHEDULED", "COMPLETED", "CANCELLED"] as const;
export type PetVisitStatus = (typeof PET_VISIT_STATUSES)[number];
export const PET_VISIT_REASONS = ["CHECKUP", "VACCINATION", "ILLNESS", "EMERGENCY", "SURGERY", "DENTAL", "FOLLOW_UP", "OTHER"] as const;
export type PetVisitReason = (typeof PET_VISIT_REASONS)[number];

/** El orden es el de los formularios: primero lo de un perro (paseo y comida). */
export const PET_CARE_TASK_KINDS = ["WALK", "FEEDING", "GROOMING", "PLAY", "LITTER", "OTHER"] as const;
export type PetCareTaskKind = (typeof PET_CARE_TASK_KINDS)[number];
export const PET_CARE_ASSIGNMENTS = ["FIXED", "ROTATION", "ANYONE"] as const;
export type PetCareAssignment = (typeof PET_CARE_ASSIGNMENTS)[number];
export const PET_CARE_LOG_STATUSES = ["DONE", "SKIPPED"] as const;
export type PetCareLogStatus = (typeof PET_CARE_LOG_STATUSES)[number];
export const PET_ROTATION_MODES = ["DAY", "WEEK"] as const;
export type PetRotationMode = (typeof PET_ROTATION_MODES)[number];

export const PET_INSURANCE_TYPES = ["LIABILITY", "HEALTH", "COMBINED", "OTHER"] as const;
export type PetInsuranceType = (typeof PET_INSURANCE_TYPES)[number];
export const PET_PAYMENT_FREQUENCIES = ["MONTHLY", "QUARTERLY", "SEMIANNUAL", "ANNUAL"] as const;
export type PetPaymentFrequency = (typeof PET_PAYMENT_FREQUENCIES)[number];
export const PET_POLICY_STATUSES = ["ACTIVE", "EXPIRED", "CANCELLED"] as const;
export type PetPolicyStatus = (typeof PET_POLICY_STATUSES)[number];
export const PET_FOOD_TYPES = ["DRY", "WET", "RAW", "HOMEMADE", "MIXED", "OTHER"] as const;
export type PetFoodType = (typeof PET_FOOD_TYPES)[number];
export const PET_SUPPLY_CATEGORIES = ["FOOD", "LITTER", "ANTIPARASITIC", "HYGIENE", "TREATS", "OTHER"] as const;
export type PetSupplyCategory = (typeof PET_SUPPLY_CATEGORIES)[number];
export const PET_SUPPLY_UNITS = ["GRAM", "MILLILITER", "UNIT"] as const;
export type PetSupplyUnit = (typeof PET_SUPPLY_UNITS)[number];
export const PET_RESTOCK_MODES = ["ESTIMATED", "FIXED_INTERVAL", "MANUAL"] as const;
export type PetRestockMode = (typeof PET_RESTOCK_MODES)[number];
export const PET_SERVICE_KINDS = ["GROOMING", "BOARDING", "DAYCARE", "WALKING", "TRAINING", "INSURANCE_PREMIUM", "FEE", "ACCESSORY", "OTHER"] as const;
export type PetServiceKind = (typeof PET_SERVICE_KINDS)[number];
/** Lo que se reserva: admite una fecha futura y sale en la agenda. Lo demás se apunta cuando se paga. */
export const RESERVABLE_SERVICE_KINDS = ["GROOMING", "BOARDING", "DAYCARE", "WALKING", "TRAINING", "OTHER"] as const satisfies readonly PetServiceKind[];
export const isReservable = (kind: PetServiceKind): boolean => (RESERVABLE_SERVICE_KINDS as readonly PetServiceKind[]).includes(kind);

// Vistas: no son columnas.

/** «Próximos cuidados» (RF-MAS-120). `INSURANCE` y `RESTOCK`, con los seguros y los suministros. */
export const UPCOMING_KINDS = ["CARE_PLAN", "VISIT", "FOLLOW_UP", "DOCUMENT", "INSURANCE", "RESTOCK"] as const;
export type UpcomingKind = (typeof UPCOMING_KINDS)[number];
export const DUE_STATUSES = ["OVERDUE", "DUE_SOON", "OK"] as const;
export type DueStatus = (typeof DUE_STATUSES)[number];
export const TIMELINE_KINDS = ["VACCINATION", "DEWORMING", "VISIT", "MEDICATION"] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];
export const TODAY_KINDS = ["DOSE", "ROUTINE", "EXTRA"] as const;
export type TodayKind = (typeof TODAY_KINDS)[number];
/** `PENDING`: aún no es su hora. `LATE`: ha pasado y sigue sin marcar. `UNCONFIRMED`, solo tomas (RF-MAS-46). */
export const TODAY_STATUSES = ["PENDING", "LATE", "UNCONFIRMED", "DONE", "SKIPPED"] as const;
export type TodayStatus = (typeof TODAY_STATUSES)[number];
/** Origen de un coste en el desglose de una mascota (RF-MAS-113). `ALLOCATED`: gastos imputados (RF-MAS-116). */
export const PET_COST_ORIGINS = ["VET", "SUPPLY", "SERVICE", "INSURANCE", "ALLOCATED"] as const;
export type PetCostOrigin = (typeof PET_COST_ORIGINS)[number];
