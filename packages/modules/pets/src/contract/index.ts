// Contrato de API del módulo «Mascotas» (oRPC, contract-first con rutas REST reales).
// Rutas bajo /api/v1/households/{householdId}/pets. Especificación: docs/spec/04-mascotas.md,
// apartado 5.1.
import { z } from "zod";
import { base, householdParams, householdRoute, pageOf, pageQuerySchema } from "@fogarr/core/contract";
import { COST_LOCKED_ERRORS } from "@fogarr/core/kernel";
import { petsSettingsSchema, updateSettingsSchema } from "../domain/settings";
import {
  bulkVaccinationsSchema,
  careLoggedSchema,
  carePlanSchema,
  carePlanTemplateSchema,
  careSheetSchema,
  careTaskSchema,
  copyCarePlansSchema,
  costSummarySchema,
  createCarePlanSchema,
  createCareTaskSchema,
  createDewormingSchema,
  createDietSchema,
  createInsurancePolicySchema,
  createMedicationSchema,
  createPetSchema,
  cancelServiceRecordSchema,
  createServiceRecordSchema,
  createSupplyPurchaseSchema,
  createSupplySchema,
  createVaccinationSchema,
  createVisitSchema,
  createWeightSchema,
  deletedSchema,
  dewormingSchema,
  dietSchema,
  doseLoggedSchema,
  healthRecordSchema,
  idSchema,
  insurancePolicyListInputSchema,
  insurancePolicySchema,
  locatedEntitySchema,
  logCareSchema,
  logDoseSchema,
  medicationDetailSchema,
  medicationDoseSchema,
  medicationListInputSchema,
  medicationSchema,
  petCostsInputSchema,
  petCostsSchema,
  petDetailSchema,
  petIdFilterSchema,
  petListInputSchema,
  petSchema,
  removeCostableSchema,
  removePetSchema,
  renewInsurancePolicySchema,
  restockRequestedSchema,
  serviceRecordListInputSchema,
  serviceRecordSchema,
  setPetStatusSchema,
  supplyListInputSchema,
  supplyPurchaseSchema,
  supplySchema,
  timelineInputSchema,
  timelineItemSchema,
  todayInputSchema,
  todaySchema,
  upcomingInputSchema,
  upcomingListSchema,
  updateCarePlanSchema,
  updateCareTaskSchema,
  updateDewormingSchema,
  updateDietSchema,
  updateInsurancePolicySchema,
  updateMedicationSchema,
  updatePetSchema,
  updateServiceRecordSchema,
  updateSupplySchema,
  updateVaccinationSchema,
  updateVisitSchema,
  vaccinationSchema,
  vetVisitSchema,
  visitListInputSchema,
  weightEntrySchema,
} from "../domain/types";
import { serviceRecordDetailSchema, supplyPurchaseDetailSchema, vetVisitDetailSchema } from "./schemas";

const PET_MICROCHIP_DUPLICATED = { status: 409, message: "Ya hay otra mascota con ese microchip" } as const;
const PET_SERVICE_CANCELLED = { status: 409, message: "Una reserva cancelada no cambia de tipo ni de fechas" } as const;
const PET_SERVICE_NOT_CANCELLABLE = { status: 409, message: "Solo se cancela lo que aún no ha empezado" } as const;
/** El `id` del formulario ya guardó un alta, con otros datos. */
const PET_RECORD_ALREADY_SAVED = { status: 409, message: "Ya se guardó antes con otros datos" } as const;
const PET_NOT_ACTIVE = { status: 409, message: "La mascota ya no está activa" } as const;
const PET_MEDICATION_NOT_ACTIVE = { status: 409, message: "La medicación no admite ese cambio" } as const;
const PET_VISIT_ALREADY_COMPLETED = { status: 409, message: "La visita ya no está programada" } as const;
const PET_DIET_OVERLAP = { status: 409, message: "Ya hay una dieta en esas fechas" } as const;
const CONFIRM_NAME_MISMATCH = { status: 422, message: "El nombre escrito no es el de la mascota" } as const;

const petParams = householdParams.extend({ petId: idSchema });

// Marcar una toma y marcar una rutina son las únicas que se encolan sin conexión (apartado 6.2): sus
// respuestas se guardan 30 días para repetirlas y no llevan más que la propia marca.
export const petsContract = {
  settings: {
    get: base
      .meta({ module: "pets", permission: "pets.pet.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/settings"), summary: "Ajustes de Mascotas del hogar" })
      .input(householdParams)
      .output(petsSettingsSchema),
    update: base
      .meta({ module: "pets", permission: "pets.settings.manage", since: 42 })
      .route({ method: "PATCH", path: householdRoute("/pets/settings"), summary: "Cambia los ajustes enviados" })
      .input(householdParams.extend(updateSettingsSchema.shape))
      .output(petsSettingsSchema),
  },
  entities: {
    locate: base
      .meta({ module: "pets", permission: "pets.pet.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/entities/{entityType}/{entityId}"), summary: "Pantalla que muestra un registro (para /pets/go/…)" })
      .input(householdParams.extend({ entityType: z.string().min(1).max(64), entityId: idSchema }))
      .output(locatedEntitySchema),
  },
  pets: {
    list: base
      .meta({ module: "pets", permission: "pets.pet.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/pets/pets"), summary: "Mascotas del hogar" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(petListInputSchema.shape))
      .output(pageOf(petSchema)),
    create: base
      .meta({ module: "pets", permission: "pets.pet.create", since: 42 })
      .errors({ PET_MICROCHIP_DUPLICATED })
      .route({ method: "POST", path: householdRoute("/pets/pets"), successStatus: 201, summary: "Da de alta una mascota" })
      .input(householdParams.extend(createPetSchema.shape))
      .output(petDetailSchema),
    get: base
      .meta({ module: "pets", permission: "pets.pet.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/pets/{petId}"), summary: "Ficha de una mascota" })
      .input(petParams)
      .output(petDetailSchema),
    update: base
      .meta({ module: "pets", permission: "pets.pet.update", since: 42 })
      .errors({ PET_MICROCHIP_DUPLICATED })
      .route({ method: "PATCH", path: householdRoute("/pets/pets/{petId}"), summary: "Cambia la ficha de una mascota" })
      .input(petParams.extend(updatePetSchema.shape))
      .output(petDetailSchema),
    setStatus: base
      .meta({ module: "pets", permission: "pets.pet.update", since: 42 })
      .route({ method: "PUT", path: householdRoute("/pets/pets/{petId}/status"), summary: "Cambia su estado: activa, fallecida, cedida o perdida" })
      .input(petParams.extend(setPetStatusSchema.shape))
      .output(petDetailSchema),
    timeline: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/pets/{petId}/timeline"), summary: "Cartilla: vacunas, desparasitaciones, visitas y tratamientos, de lo último a lo más antiguo" })
      .input(petParams.extend(pageQuerySchema.shape).extend(timelineInputSchema.shape))
      .output(pageOf(timelineItemSchema)),
    costs: base
      .meta({ module: "pets", permission: "pets.cost.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/pets/{petId}/costs"), summary: "Lo gastado en una mascota y su desglose" })
      .input(petParams.extend(petCostsInputSchema.shape))
      .output(petCostsSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.pet.delete", since: 43 })
      .errors({ CONFIRM_NAME_MISMATCH, ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/pets/pets/{petId}"), summary: "Borra una mascota con todo lo suyo. No se puede deshacer" })
      .input(petParams.extend(removePetSchema.shape))
      .output(deletedSchema),
    healthRecord: base
      .meta({ module: "pets", permission: "pets.health.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/pets/{petId}/health-record"), summary: "Cartilla para imprimir" })
      .input(petParams)
      .output(healthRecordSchema),
    careSheet: base
      .meta({ module: "pets", permission: "pets.pet.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/pets/{petId}/care-sheet"), summary: "Ficha para quien la cuida unos días, sin costes" })
      .input(petParams)
      .output(careSheetSchema),
  },
  weights: {
    list: base
      .meta({ module: "pets", permission: "pets.pet.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/weights"), summary: "Pesajes de una mascota, del último al más antiguo" })
      .input(householdParams.extend(pageQuerySchema.shape).extend({ petId: idSchema }))
      .output(pageOf(weightEntrySchema)),
    create: base
      .meta({ module: "pets", permission: "pets.weight.create", since: 42 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/weights"), successStatus: 201, summary: "Apunta un pesaje" })
      .input(householdParams.extend(createWeightSchema.shape))
      .output(weightEntrySchema),
    remove: base
      .meta({ module: "pets", permission: "pets.health.delete", since: 42 })
      .route({ method: "DELETE", path: householdRoute("/pets/weights/{weightId}"), summary: "Borra un pesaje" })
      .input(householdParams.extend({ weightId: idSchema }))
      .output(deletedSchema),
  },
  carePlanTemplates: {
    list: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/care-plan-templates"), summary: "Pautas sugeridas para una especie (ninguna, mientras no haya un conjunto revisado)" })
      .input(householdParams.extend({ speciesKey: z.string().min(1).max(40) }))
      .output(z.object({ items: z.array(carePlanTemplateSchema) })),
  },
  carePlans: {
    list: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/care-plans"), summary: "Pautas preventivas (con petId, los de una mascota)" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(petIdFilterSchema.shape))
      .output(pageOf(carePlanSchema)),
    create: base
      .meta({ module: "pets", permission: "pets.health.create", since: 42 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/care-plans"), successStatus: 201, summary: "Crea una pauta y su aviso" })
      .input(householdParams.extend(createCarePlanSchema.shape))
      .output(carePlanSchema),
    get: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/care-plans/{carePlanId}"), summary: "Una pauta" })
      .input(householdParams.extend({ carePlanId: idSchema }))
      .output(carePlanSchema),
    update: base
      .meta({ module: "pets", permission: "pets.health.update", since: 42 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "PATCH", path: householdRoute("/pets/care-plans/{carePlanId}"), summary: "Cambia, desactiva o reactiva una pauta" })
      .input(householdParams.extend({ carePlanId: idSchema }).extend(updateCarePlanSchema.shape))
      .output(carePlanSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.health.delete", since: 42 })
      .route({ method: "DELETE", path: householdRoute("/pets/care-plans/{carePlanId}"), summary: "Borra una pauta y su aviso; los registros se conservan" })
      .input(householdParams.extend({ carePlanId: idSchema }))
      .output(deletedSchema),
    copy: base
      .meta({ module: "pets", permission: "pets.health.create", since: 43 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/care-plans/copy"), successStatus: 201, summary: "Copia pautas de otra mascota, sin fechas" })
      .input(householdParams.extend(copyCarePlansSchema.shape))
      .output(z.object({ items: z.array(carePlanSchema) })),
  },
  vaccinations: {
    list: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/vaccinations"), summary: "Vacunas puestas (con petId, los de una mascota)" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(petIdFilterSchema.shape))
      .output(pageOf(vaccinationSchema)),
    create: base
      .meta({ module: "pets", permission: "pets.health.create", since: 42 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/vaccinations"), successStatus: 201, summary: "Registra una vacuna y avanza su pauta" })
      .input(householdParams.extend(createVaccinationSchema.shape))
      .output(vaccinationSchema),
    get: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/vaccinations/{vaccinationId}"), summary: "Una vacuna" })
      .input(householdParams.extend({ vaccinationId: idSchema }))
      .output(vaccinationSchema),
    update: base
      .meta({ module: "pets", permission: "pets.health.update", since: 42 })
      .route({ method: "PATCH", path: householdRoute("/pets/vaccinations/{vaccinationId}"), summary: "Cambia una vacuna" })
      .input(householdParams.extend({ vaccinationId: idSchema }).extend(updateVaccinationSchema.shape))
      .output(vaccinationSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.health.delete", since: 42 })
      .route({ method: "DELETE", path: householdRoute("/pets/vaccinations/{vaccinationId}"), summary: "Borra una vacuna: su pauta vuelve a la vez anterior" })
      .input(householdParams.extend({ vaccinationId: idSchema }))
      .output(deletedSchema),
    createMany: base
      .meta({ module: "pets", permission: "pets.health.create", since: 43 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/vaccinations/bulk"), successStatus: 201, summary: "Vuelca varias vacunas de una cartilla en papel" })
      .input(householdParams.extend(bulkVaccinationsSchema.shape))
      .output(z.object({ items: z.array(vaccinationSchema) })),
  },
  dewormings: {
    list: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/dewormings"), summary: "Desparasitaciones (con petId, los de una mascota)" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(petIdFilterSchema.shape))
      .output(pageOf(dewormingSchema)),
    create: base
      .meta({ module: "pets", permission: "pets.health.create", since: 42 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/dewormings"), successStatus: 201, summary: "Registra una desparasitación y avanza su pauta" })
      .input(householdParams.extend(createDewormingSchema.shape))
      .output(dewormingSchema),
    get: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/dewormings/{dewormingId}"), summary: "Una desparasitación" })
      .input(householdParams.extend({ dewormingId: idSchema }))
      .output(dewormingSchema),
    update: base
      .meta({ module: "pets", permission: "pets.health.update", since: 42 })
      .route({ method: "PATCH", path: householdRoute("/pets/dewormings/{dewormingId}"), summary: "Cambia una desparasitación" })
      .input(householdParams.extend({ dewormingId: idSchema }).extend(updateDewormingSchema.shape))
      .output(dewormingSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.health.delete", since: 42 })
      .route({ method: "DELETE", path: householdRoute("/pets/dewormings/{dewormingId}"), summary: "Borra una desparasitación: su pauta vuelve a la vez anterior" })
      .input(householdParams.extend({ dewormingId: idSchema }))
      .output(deletedSchema),
  },
  medications: {
    list: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/medications"), summary: "Medicación (con petId, los de una mascota)" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(medicationListInputSchema.shape))
      .output(pageOf(medicationSchema)),
    create: base
      .meta({ module: "pets", permission: "pets.health.create", since: 42 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/medications"), successStatus: 201, summary: "Crea una medicación con su pauta y sus avisos" })
      .input(householdParams.extend(createMedicationSchema.shape))
      .output(medicationDetailSchema),
    get: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/medications/{medicationId}"), summary: "Una medicación, con las tomas de hoy, las que faltan por confirmar y su cumplimiento" })
      .input(householdParams.extend({ medicationId: idSchema }))
      .output(medicationDetailSchema),
    update: base
      .meta({ module: "pets", permission: "pets.health.update", since: 42 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "PATCH", path: householdRoute("/pets/medications/{medicationId}"), summary: "Cambia una medicación; lo ya marcado y lo que falta por confirmar se conserva" })
      .input(householdParams.extend({ medicationId: idSchema }).extend(updateMedicationSchema.shape))
      .output(medicationDetailSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.health.delete", since: 42 })
      .route({ method: "DELETE", path: householdRoute("/pets/medications/{medicationId}"), summary: "Borra una medicación con sus tomas y sus avisos" })
      .input(householdParams.extend({ medicationId: idSchema }))
      .output(deletedSchema),
    pause: base
      .meta({ module: "pets", permission: "pets.health.update", since: 42 })
      .errors({ PET_MEDICATION_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/medications/{medicationId}/pause"), summary: "Pausa los avisos; las tomas que ya habían llegado quedan sin confirmar" })
      .input(householdParams.extend({ medicationId: idSchema }))
      .output(medicationDetailSchema),
    resume: base
      .meta({ module: "pets", permission: "pets.health.update", since: 42 })
      .errors({ PET_MEDICATION_NOT_ACTIVE, PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/medications/{medicationId}/resume"), summary: "Reanuda una medicación pausada desde la próxima toma" })
      .input(householdParams.extend({ medicationId: idSchema }))
      .output(medicationDetailSchema),
    finish: base
      .meta({ module: "pets", permission: "pets.health.update", since: 42 })
      .errors({ PET_MEDICATION_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/medications/{medicationId}/finish"), summary: "Da por terminado el tratamiento" })
      .input(householdParams.extend({ medicationId: idSchema }))
      .output(medicationDetailSchema),
  },
  medicationDoses: {
    list: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/medication-doses"), summary: "Tomas marcadas de una medicación, de la última a la más antigua" })
      .input(householdParams.extend(pageQuerySchema.shape).extend({ medicationId: idSchema }))
      .output(pageOf(medicationDoseSchema)),
    create: base
      .meta({ module: "pets", permission: "pets.medication.logDose", since: 42, offline: true })
      .route({ method: "POST", path: householdRoute("/pets/medication-doses"), summary: "Marca una toma como dada u omitida. Si ya estaba marcada, devuelve la que hay sin cambiarla (acepta un id de cliente)" })
      .input(householdParams.extend(logDoseSchema.shape))
      .output(doseLoggedSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.medication.logDose", since: 42 })
      .route({ method: "DELETE", path: householdRoute("/pets/medication-doses/{doseId}"), summary: "Deshace una toma; si era programada, vuelve a quedar sin confirmar" })
      .input(householdParams.extend({ doseId: idSchema }))
      .output(deletedSchema),
  },
  visits: {
    list: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/visits"), summary: "Visitas al veterinario (con petId, los de una mascota)" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(visitListInputSchema.shape))
      .output(pageOf(vetVisitSchema)),
    create: base
      .meta({ module: "pets", permission: "pets.health.create", since: 42 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/visits"), successStatus: 201, summary: "Programa una visita o registra una ya hecha" })
      .input(householdParams.extend(createVisitSchema.shape))
      .output(vetVisitDetailSchema),
    get: base
      .meta({ module: "pets", permission: "pets.health.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/visits/{visitId}"), summary: "Una visita, con sus registros y su coste" })
      .input(householdParams.extend({ visitId: idSchema }))
      .output(vetVisitDetailSchema),
    update: base
      .meta({ module: "pets", permission: "pets.health.update", since: 42 })
      .errors({ ...COST_LOCKED_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/pets/visits/{visitId}"), summary: "Cambia una visita" })
      .input(householdParams.extend({ visitId: idSchema }).extend(updateVisitSchema.shape))
      .output(vetVisitDetailSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.health.delete", since: 42 })
      .errors({ ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/pets/visits/{visitId}"), summary: "Borra una visita y su coste; sus registros se conservan" })
      .input(householdParams.extend({ visitId: idSchema }).extend(removeCostableSchema.shape))
      .output(deletedSchema),
    complete: base
      .meta({ module: "pets", permission: "pets.health.update", since: 42 })
      .errors({ PET_VISIT_ALREADY_COMPLETED, ...COST_LOCKED_ERRORS })
      .route({ method: "POST", path: householdRoute("/pets/visits/{visitId}/complete"), summary: "Convierte en hecha una visita programada, con lo que se indique" })
      .input(householdParams.extend({ visitId: idSchema }).extend(updateVisitSchema.shape))
      .output(vetVisitDetailSchema),
    cancel: base
      .meta({ module: "pets", permission: "pets.health.update", since: 42 })
      .errors({ PET_VISIT_ALREADY_COMPLETED })
      .route({ method: "POST", path: householdRoute("/pets/visits/{visitId}/cancel"), summary: "Cancela una visita programada y su aviso" })
      .input(householdParams.extend({ visitId: idSchema }))
      .output(vetVisitDetailSchema),
  },
  careTasks: {
    list: base
      .meta({ module: "pets", permission: "pets.care.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/care-tasks"), summary: "Rutinas de cuidado (con petId, los de una mascota)" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(petIdFilterSchema.shape))
      .output(pageOf(careTaskSchema)),
    create: base
      .meta({ module: "pets", permission: "pets.care.manage", since: 42 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/care-tasks"), successStatus: 201, summary: "Crea una rutina y sus avisos" })
      .input(householdParams.extend(createCareTaskSchema.shape))
      .output(careTaskSchema),
    get: base
      .meta({ module: "pets", permission: "pets.care.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/care-tasks/{careTaskId}"), summary: "Una rutina" })
      .input(householdParams.extend({ careTaskId: idSchema }))
      .output(careTaskSchema),
    update: base
      .meta({ module: "pets", permission: "pets.care.manage", since: 42 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "PATCH", path: householdRoute("/pets/care-tasks/{careTaskId}"), summary: "Cambia, desactiva o reactiva una rutina" })
      .input(householdParams.extend({ careTaskId: idSchema }).extend(updateCareTaskSchema.shape))
      .output(careTaskSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.care.manage", since: 42 })
      .route({ method: "DELETE", path: householdRoute("/pets/care-tasks/{careTaskId}"), summary: "Borra una rutina y sus avisos; lo ya hecho se conserva" })
      .input(householdParams.extend({ careTaskId: idSchema }))
      .output(deletedSchema),
  },
  careLogs: {
    create: base
      .meta({ module: "pets", permission: "pets.care.log", since: 42, offline: true })
      .route({ method: "POST", path: householdRoute("/pets/care-logs"), summary: "Marca una rutina o apunta un cuidado suelto. Si ya estaba marcada, devuelve la que hay sin cambiarla (acepta un id de cliente)" })
      .input(householdParams.extend(logCareSchema.shape))
      .output(careLoggedSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.care.log", since: 42 })
      .route({ method: "DELETE", path: householdRoute("/pets/care-logs/{careLogId}"), summary: "Desmarca un cuidado" })
      .input(householdParams.extend({ careLogId: idSchema }))
      .output(deletedSchema),
  },
  today: {
    get: base
      .meta({ module: "pets", permission: "pets.care.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/today"), summary: "Rutinas y tomas de un día y todas las tomas sin confirmar" })
      .input(householdParams.extend(todayInputSchema.shape))
      .output(todaySchema),
  },
  upcoming: {
    list: base
      .meta({ module: "pets", permission: "pets.pet.read", since: 42 })
      .route({ method: "GET", path: householdRoute("/pets/upcoming"), summary: "Próximos cuidados: lo vencido y lo que vence pronto" })
      .input(householdParams.extend(upcomingInputSchema.shape))
      .output(upcomingListSchema),
  },
  insurancePolicies: {
    list: base
      .meta({ module: "pets", permission: "pets.insurance.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/insurance-policies"), summary: "Pólizas (con petId, las que cubren a una mascota)" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(insurancePolicyListInputSchema.shape))
      .output(pageOf(insurancePolicySchema)),
    create: base
      .meta({ module: "pets", permission: "pets.insurance.manage", since: 43 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/insurance-policies"), successStatus: 201, summary: "Registra una póliza" })
      .input(householdParams.extend(createInsurancePolicySchema.shape))
      .output(insurancePolicySchema),
    get: base
      .meta({ module: "pets", permission: "pets.insurance.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/insurance-policies/{policyId}"), summary: "Una póliza" })
      .input(householdParams.extend({ policyId: idSchema }))
      .output(insurancePolicySchema),
    update: base
      .meta({ module: "pets", permission: "pets.insurance.manage", since: 43 })
      .route({ method: "PATCH", path: householdRoute("/pets/insurance-policies/{policyId}"), summary: "Cambia una póliza" })
      .input(householdParams.extend({ policyId: idSchema }).extend(updateInsurancePolicySchema.shape))
      .output(insurancePolicySchema),
    remove: base
      .meta({ module: "pets", permission: "pets.insurance.manage", since: 43 })
      .route({ method: "DELETE", path: householdRoute("/pets/insurance-policies/{policyId}"), summary: "Borra una póliza" })
      .input(householdParams.extend({ policyId: idSchema }))
      .output(deletedSchema),
    renew: base
      .meta({ module: "pets", permission: "pets.insurance.manage", since: 43 })
      .route({ method: "POST", path: householdRoute("/pets/insurance-policies/{policyId}/renew"), summary: "Anota que se ha renovado y mueve el aviso" })
      .input(householdParams.extend({ policyId: idSchema }).extend(renewInsurancePolicySchema.shape))
      .output(insurancePolicySchema),
  },
  diets: {
    list: base
      .meta({ module: "pets", permission: "pets.pet.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/diets"), summary: "Dietas, la vigente primero" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(petIdFilterSchema.shape))
      .output(pageOf(dietSchema)),
    create: base
      .meta({ module: "pets", permission: "pets.supply.manage", since: 43 })
      .errors({ PET_NOT_ACTIVE, PET_DIET_OVERLAP })
      .route({ method: "POST", path: householdRoute("/pets/diets"), successStatus: 201, summary: "Registra una dieta" })
      .input(householdParams.extend(createDietSchema.shape))
      .output(dietSchema),
    get: base
      .meta({ module: "pets", permission: "pets.pet.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/diets/{dietId}"), summary: "Una dieta" })
      .input(householdParams.extend({ dietId: idSchema }))
      .output(dietSchema),
    update: base
      .meta({ module: "pets", permission: "pets.supply.manage", since: 43 })
      .errors({ PET_DIET_OVERLAP })
      .route({ method: "PATCH", path: householdRoute("/pets/diets/{dietId}"), summary: "Cambia una dieta" })
      .input(householdParams.extend({ dietId: idSchema }).extend(updateDietSchema.shape))
      .output(dietSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.supply.manage", since: 43 })
      .route({ method: "DELETE", path: householdRoute("/pets/diets/{dietId}"), summary: "Borra una dieta" })
      .input(householdParams.extend({ dietId: idSchema }))
      .output(deletedSchema),
  },
  supplies: {
    list: base
      .meta({ module: "pets", permission: "pets.supply.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/supplies"), summary: "Suministros, el que antes se acaba primero (con petId, también los de todas)" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(supplyListInputSchema.shape))
      .output(pageOf(supplySchema)),
    create: base
      .meta({ module: "pets", permission: "pets.supply.manage", since: 43 })
      .errors({ PET_NOT_ACTIVE })
      .route({ method: "POST", path: householdRoute("/pets/supplies"), successStatus: 201, summary: "Registra un suministro" })
      .input(householdParams.extend(createSupplySchema.shape))
      .output(supplySchema),
    get: base
      .meta({ module: "pets", permission: "pets.supply.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/supplies/{supplyId}"), summary: "Un suministro" })
      .input(householdParams.extend({ supplyId: idSchema }))
      .output(supplySchema),
    update: base
      .meta({ module: "pets", permission: "pets.supply.manage", since: 43 })
      .errors({ ...COST_LOCKED_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/pets/supplies/{supplyId}"), summary: "Cambia un suministro" })
      .input(householdParams.extend({ supplyId: idSchema }).extend(updateSupplySchema.shape))
      .output(supplySchema),
    remove: base
      .meta({ module: "pets", permission: "pets.supply.manage", since: 43 })
      .errors({ ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/pets/supplies/{supplyId}"), summary: "Borra un suministro" })
      .input(householdParams.extend({ supplyId: idSchema }).extend(removeCostableSchema.shape))
      .output(deletedSchema),
    requestRestock: base
      .meta({ module: "pets", permission: "pets.supply.recordPurchase", since: 43 })
      .route({ method: "POST", path: householdRoute("/pets/supplies/{supplyId}/request-restock"), summary: "Crea la propuesta a la lista de la compra o devuelve la pendiente" })
      .input(householdParams.extend({ supplyId: idSchema }))
      .output(restockRequestedSchema),
  },
  supplyPurchases: {
    list: base
      .meta({ module: "pets", permission: "pets.supply.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/supply-purchases"), summary: "Compras de suministros, la última primero" })
      .input(householdParams.extend(pageQuerySchema.shape).extend({ supplyId: idSchema.optional() }))
      .output(pageOf(supplyPurchaseSchema)),
    create: base
      .meta({ module: "pets", permission: "pets.supply.recordPurchase", since: 43 })
      .errors({ PET_NOT_ACTIVE, PET_RECORD_ALREADY_SAVED })
      .route({ method: "POST", path: householdRoute("/pets/supply-purchases"), successStatus: 201, summary: "Registra una compra" })
      .input(householdParams.extend(createSupplyPurchaseSchema.shape))
      .output(supplyPurchaseDetailSchema),
    get: base
      .meta({ module: "pets", permission: "pets.supply.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/supply-purchases/{purchaseId}"), summary: "Una compra" })
      .input(householdParams.extend({ purchaseId: idSchema }))
      .output(supplyPurchaseDetailSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.supply.recordPurchase", since: 43 })
      .errors({ ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/pets/supply-purchases/{purchaseId}"), summary: "Borra una compra" })
      .input(householdParams.extend({ purchaseId: idSchema }).extend(removeCostableSchema.shape))
      .output(deletedSchema),
  },
  serviceRecords: {
    list: base
      .meta({ module: "pets", permission: "pets.cost.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/service-records"), summary: "Servicios y otros gastos, el último primero" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(serviceRecordListInputSchema.shape))
      .output(pageOf(serviceRecordSchema)),
    create: base
      .meta({ module: "pets", permission: "pets.supply.manage", since: 43 })
      .errors({ PET_NOT_ACTIVE, PET_RECORD_ALREADY_SAVED })
      .route({ method: "POST", path: householdRoute("/pets/service-records"), successStatus: 201, summary: "Registra un servicio" })
      .input(householdParams.extend(createServiceRecordSchema.shape))
      .output(serviceRecordDetailSchema),
    get: base
      .meta({ module: "pets", permission: "pets.cost.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/service-records/{serviceRecordId}"), summary: "Un servicio" })
      .input(householdParams.extend({ serviceRecordId: idSchema }))
      .output(serviceRecordDetailSchema),
    update: base
      .meta({ module: "pets", permission: "pets.supply.manage", since: 43 })
      .errors({ ...COST_LOCKED_ERRORS, PET_SERVICE_CANCELLED })
      .route({ method: "PATCH", path: householdRoute("/pets/service-records/{serviceRecordId}"), summary: "Cambia un servicio" })
      .input(householdParams.extend({ serviceRecordId: idSchema }).extend(updateServiceRecordSchema.shape))
      .output(serviceRecordDetailSchema),
    cancel: base
      .meta({ module: "pets", permission: "pets.supply.manage", since: 43 })
      .errors({ ...COST_LOCKED_ERRORS, PET_SERVICE_NOT_CANCELLABLE })
      .route({ method: "POST", path: householdRoute("/pets/service-records/{serviceRecordId}/cancel"), summary: "Cancela una reserva que aún no ha empezado" })
      .input(householdParams.extend({ serviceRecordId: idSchema }).extend(cancelServiceRecordSchema.shape))
      .output(serviceRecordDetailSchema),
    remove: base
      .meta({ module: "pets", permission: "pets.supply.manage", since: 43 })
      .errors({ ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/pets/service-records/{serviceRecordId}"), summary: "Borra un servicio" })
      .input(householdParams.extend({ serviceRecordId: idSchema }).extend(removeCostableSchema.shape))
      .output(deletedSchema),
  },
  costs: {
    summary: base
      .meta({ module: "pets", permission: "pets.cost.read", since: 43 })
      .route({ method: "GET", path: householdRoute("/pets/costs/summary"), summary: "Lo gastado por mascota y lo compartido" })
      .input(householdParams.extend(petCostsInputSchema.shape))
      .output(costSummarySchema),
  },
};

export type PetsContract = typeof petsContract;
