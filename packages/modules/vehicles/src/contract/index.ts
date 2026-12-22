// Contrato de API del módulo «Vehículos» (oRPC, contract-first con rutas REST reales).
// Rutas bajo /api/v1/households/{householdId}/vehicles. Especificación:
// docs/spec/05-vehiculos.md, apartado 5.
import { z } from "zod";
import { base, householdParams, householdRoute, pageOf, pageQuerySchema } from "@fogarr/core/contract";
import { COST_LOCKED_ERRORS } from "@fogarr/core/kernel";
import { updateSettingsSchema, vehiclesSettingsSchema } from "../domain/settings";
import {
  addAttachmentSchema,
  archiveVehicleSchema,
  consumptionSchema,
  costBreakdownInputSchema,
  costBreakdownSchema,
  createFineSchema,
  createInspectionSchema,
  createIssueSchema,
  createOdometerReadingSchema,
  createOtherCostSchema,
  createPolicySchema,
  createRefuelSchema,
  createServicePlanSchema,
  createServiceRecordSchema,
  createTaxPaymentSchema,
  createVehicleSchema,
  deletedSchema,
  exportVehicleInputSchema,
  exportVehicleOutputSchema,
  fineSchema,
  idSchema,
  inspectionSchema,
  insurancePolicySchema,
  issueListInputSchema,
  issueSchema,
  issueWrittenSchema,
  locatedEntitySchema,
  odometerConflictDataSchema,
  odometerReadingSchema,
  odometerReadingWrittenSchema,
  otherCostSchema,
  payFineSchema,
  payTaxSchema,
  rangeInputSchema,
  refuelListInputSchema,
  refuelSchema,
  removeCostableSchema,
  removeVehicleSchema,
  renewPolicySchema,
  replaceDriversSchema,
  replaceOdometerSchema,
  servicePlanSchema,
  serviceRecordListInputSchema,
  serviceRecordSchema,
  serviceTemplateInputSchema,
  serviceTemplateSchema,
  taxPaymentSchema,
  tcoInputSchema,
  tcoSchema,
  timelineInputSchema,
  timelineItemSchema,
  updateFineSchema,
  updateInspectionSchema,
  updateIssueSchema,
  updateOdometerReadingSchema,
  updateOtherCostSchema,
  updatePolicySchema,
  updateRefuelSchema,
  updateServicePlanSchema,
  updateServiceRecordSchema,
  updateTaxPaymentSchema,
  updateVehicleSchema,
  vehicleDetailSchema,
  vehicleListInputSchema,
  vehicleSchema,
  vehicleWrittenSchema,
  vehiclesOverviewSchema,
} from "../domain/types";
import {
  fineDetailSchema,
  inspectionDetailSchema,
  otherCostDetailSchema,
  papersSchema,
  policyDetailSchema,
  refuelDetailSchema,
  refuelWrittenSchema,
  serviceRecordDetailSchema,
  taxPaidSchema,
  taxPaymentDetailSchema,
} from "./schemas";

export * from "./schemas";

const vehicleParams = householdParams.extend({ vehicleId: idSchema });
const readingParams = vehicleParams.extend({ readingId: idSchema });
const refuelParams = vehicleParams.extend({ refuelId: idSchema });
const planParams = vehicleParams.extend({ servicePlanId: idSchema });
const recordParams = vehicleParams.extend({ serviceRecordId: idSchema });
const inspectionParams = vehicleParams.extend({ inspectionId: idSchema });
const issueParams = vehicleParams.extend({ issueId: idSchema });
const taxParams = vehicleParams.extend({ taxPaymentId: idSchema });
const fineParams = vehicleParams.extend({ fineId: idSchema });
const otherCostParams = vehicleParams.extend({ otherCostId: idSchema });
const policyParams = vehicleParams.extend({ policyId: idSchema });

const conflict = (message: string) => ({ status: 409, message }) as const;
const invalid = (message: string) => ({ status: 422, message }) as const;
const VEHICLE_PLATE_TAKEN = conflict("Ya hay un vehículo con esa matrícula");
const VEHICLE_ARCHIVED = conflict("El vehículo está archivado");
/** Ese vehículo no lleva kilómetros, energía, ITV o seguro (secciones de su ficha). */
const SECTION_DISABLED = conflict("Ese vehículo no lleva este dato");
/** Se cambia o se borra desde el registro del que sale. */
const READING_IS_DERIVED = conflict("La lectura sale de otro registro: cámbiala allí");
const ODOMETER_INCONSISTENT = { status: 422, message: "Los kilómetros no encajan con otra lectura", data: odometerConflictDataSchema } as const;
const REFUEL_AMOUNTS_MISMATCH = invalid("La cantidad por el precio no da ese importe");
const ENERGY_NOT_ALLOWED = invalid("Ese vehículo no usa esa energía");
/** Un plan por kilómetros necesita saber cuántos lleva. */
const PLAN_REQUIRES_ODOMETER = invalid("Falta saber cuántos kilómetros lleva");
const CONFIRM_NAME_MISMATCH = invalid("El nombre escrito no es el del vehículo");
/** Ya hay un registro de ese impuesto y año. */
const TAX_YEAR_EXISTS = conflict("Ya está apuntado el impuesto de ese año");

const LOG_ERRORS = { VEHICLE_ARCHIVED, SECTION_DISABLED, ODOMETER_INCONSISTENT } as const;

export const vehiclesContract = {
  overview: {
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/overview"), summary: "Próximos vencimientos de todos los vehículos" })
      .input(householdParams)
      .output(vehiclesOverviewSchema),
  },
  settings: {
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/settings"), summary: "Ajustes de Vehículos en este hogar" })
      .input(householdParams)
      .output(vehiclesSettingsSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.settings.manage", since: 39 })
      .route({ method: "PUT", path: householdRoute("/vehicles/settings"), summary: "Cambia los ajustes enviados; los avisos futuros usan los nuevos" })
      .input(householdParams.extend(updateSettingsSchema.shape))
      .output(vehiclesSettingsSchema),
  },
  entities: {
    locate: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/entities/{entityType}/{entityId}"), summary: "Ruta canónica de un registro (para /vehicles/go/…)" })
      .input(householdParams.extend({ entityType: z.string().min(1).max(64), entityId: idSchema }))
      .output(locatedEntitySchema),
  },
  vehicles: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles"), summary: "Vehículos del hogar (garaje)" })
      .input(householdParams.extend(pageQuerySchema.shape).extend(vehicleListInputSchema.shape))
      .output(pageOf(vehicleSchema)),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.create", since: 39 })
      .errors({ VEHICLE_PLATE_TAKEN, SECTION_DISABLED, ODOMETER_INCONSISTENT, PLAN_REQUIRES_ODOMETER })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles"), successStatus: 201, summary: "Da de alta un vehículo" })
      .input(householdParams.extend(createVehicleSchema.shape))
      .output(vehicleWrittenSchema),
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}"), summary: "Ficha completa de un vehículo" })
      .input(vehicleParams)
      .output(vehicleDetailSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.update", since: 39 })
      .errors({ VEHICLE_PLATE_TAKEN, ...LOG_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/vehicles/vehicles/{vehicleId}"), summary: "Cambia la ficha de un vehículo" })
      .input(vehicleParams.extend(updateVehicleSchema.shape))
      .output(vehicleWrittenSchema),
    archive: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.archive", since: 39 })
      .errors({ ...LOG_ERRORS })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/archive"), summary: "Archiva un vehículo (venta, baja…): conserva su historial y deja de avisar" })
      .input(vehicleParams.extend(archiveVehicleSchema.shape))
      .output(vehicleDetailSchema),
    restore: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.archive", since: 39 })
      .errors({ VEHICLE_PLATE_TAKEN })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/restore"), summary: "Recupera un vehículo archivado y sus avisos" })
      .input(vehicleParams)
      .output(vehicleDetailSchema),
    remove: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.delete", since: 40 })
      .errors({ CONFIRM_NAME_MISMATCH })
      .route({ method: "DELETE", path: householdRoute("/vehicles/vehicles/{vehicleId}"), summary: "Borra un vehículo con todo lo suyo. No se puede deshacer" })
      .input(vehicleParams.extend(removeVehicleSchema.shape))
      .output(deletedSchema),
  },
  drivers: {
    replace: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.update", since: 39 })
      .errors({ VEHICLE_ARCHIVED })
      .route({ method: "PUT", path: householdRoute("/vehicles/vehicles/{vehicleId}/drivers"), summary: "Sustituye los conductores habituales" })
      .input(vehicleParams.extend(replaceDriversSchema.shape))
      .output(vehicleDetailSchema),
  },
  odometerReadings: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/odometer-readings"), summary: "Lecturas, de la más reciente a la más antigua" })
      .input(vehicleParams.extend(pageQuerySchema.shape))
      .output(pageOf(odometerReadingSchema)),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.log.create", since: 39, offline: true })
      .errors({ ...LOG_ERRORS })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/odometer-readings"), successStatus: 201, summary: "Apunta una lectura (acepta un id de cliente)" })
      .input(vehicleParams.extend(createOdometerReadingSchema.shape))
      .output(odometerReadingWrittenSchema),
    replaceOdometer: base
      .meta({ module: "vehicles", permission: "vehicles.log.manage", since: 39 })
      .errors({ ...LOG_ERRORS })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/odometer-readings/replacement"), successStatus: 201, summary: "Registra un cambio de cuentakilómetros: la cuenta sigue desde lo que marcaba el anterior" })
      .input(vehicleParams.extend(replaceOdometerSchema.shape))
      .output(odometerReadingWrittenSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.log.manageOwn", since: 39 })
      .errors({ ...LOG_ERRORS, READING_IS_DERIVED })
      .route({ method: "PATCH", path: householdRoute("/vehicles/vehicles/{vehicleId}/odometer-readings/{readingId}"), summary: "Corrige una lectura apuntada a mano" })
      .input(readingParams.extend(updateOdometerReadingSchema.shape))
      .output(odometerReadingWrittenSchema),
    remove: base
      .meta({ module: "vehicles", permission: "vehicles.log.manageOwn", since: 39 })
      .errors({ ...LOG_ERRORS, READING_IS_DERIVED })
      .route({ method: "DELETE", path: householdRoute("/vehicles/vehicles/{vehicleId}/odometer-readings/{readingId}"), summary: "Borra una lectura apuntada a mano" })
      .input(readingParams)
      .output(deletedSchema),
  },
  refuels: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/refuels"), summary: "Repostajes y recargas, con el consumo de cada tramo" })
      .input(vehicleParams.extend(pageQuerySchema.shape).extend(refuelListInputSchema.shape))
      .output(pageOf(refuelSchema)),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.log.create", since: 39, offline: true })
      .errors({ ...LOG_ERRORS, REFUEL_AMOUNTS_MISMATCH, ENERGY_NOT_ALLOWED })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/refuels"), successStatus: 201, summary: "Apunta un repostaje (acepta un id de cliente)" })
      .input(vehicleParams.extend(createRefuelSchema.shape))
      .output(refuelWrittenSchema),
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/refuels/{refuelId}"), summary: "Un repostaje, con su coste" })
      .input(refuelParams)
      .output(refuelDetailSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.log.manageOwn", since: 39 })
      .errors({ ...LOG_ERRORS, REFUEL_AMOUNTS_MISMATCH, ENERGY_NOT_ALLOWED, ...COST_LOCKED_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/vehicles/vehicles/{vehicleId}/refuels/{refuelId}"), summary: "Cambia un repostaje" })
      .input(refuelParams.extend(updateRefuelSchema.shape))
      .output(refuelDetailSchema),
    remove: base
      .meta({ module: "vehicles", permission: "vehicles.log.manageOwn", since: 39 })
      .errors({ ...LOG_ERRORS, ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/vehicles/vehicles/{vehicleId}/refuels/{refuelId}"), summary: "Borra un repostaje, su lectura y su coste" })
      .input(refuelParams.extend(removeCostableSchema.shape))
      .output(deletedSchema),
    addAttachment: base
      .meta({ module: "vehicles", permission: "vehicles.log.manageOwn", since: 39, offline: true })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/refuels/{refuelId}/attachments"), summary: "Enlaza una foto del ticket ya subida" })
      .errors({ VEHICLE_ARCHIVED })
      .input(refuelParams.extend(addAttachmentSchema.shape))
      .output(refuelSchema),
  },
  consumption: {
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/consumption"), summary: "Consumo por energía, con sus tramos y medias" })
      .input(vehicleParams.extend(rangeInputSchema.shape))
      .output(consumptionSchema),
  },
  servicePlans: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/service-plans"), summary: "Planes de mantenimiento, del más urgente al menos" })
      .input(vehicleParams)
      .output(z.object({ items: z.array(servicePlanSchema) })),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.record.create", since: 39 })
      .errors({ VEHICLE_ARCHIVED, SECTION_DISABLED, PLAN_REQUIRES_ODOMETER })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/service-plans"), successStatus: 201, summary: "Crea un plan por kilómetros, por tiempo o por los dos" })
      .input(vehicleParams.extend(createServicePlanSchema.shape))
      .output(servicePlanSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.record.update", since: 39 })
      .errors({ VEHICLE_ARCHIVED, SECTION_DISABLED, PLAN_REQUIRES_ODOMETER })
      .route({ method: "PATCH", path: householdRoute("/vehicles/vehicles/{vehicleId}/service-plans/{servicePlanId}"), summary: "Cambia, pausa o reactiva un plan" })
      .input(planParams.extend(updateServicePlanSchema.shape))
      .output(servicePlanSchema),
    remove: base
      .meta({ module: "vehicles", permission: "vehicles.record.delete", since: 39 })
      .route({ method: "DELETE", path: householdRoute("/vehicles/vehicles/{vehicleId}/service-plans/{servicePlanId}"), summary: "Borra un plan y su aviso; sus intervenciones se conservan" })
      .errors({ VEHICLE_ARCHIVED })
      .input(planParams)
      .output(deletedSchema),
  },
  serviceRecords: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/service-records"), summary: "Intervenciones, de la más reciente a la más antigua" })
      .input(vehicleParams.extend(pageQuerySchema.shape).extend(serviceRecordListInputSchema.shape))
      .output(pageOf(serviceRecordSchema)),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.record.create", since: 39 })
      .errors({ ...LOG_ERRORS })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/service-records"), successStatus: 201, summary: "Registra una intervención y cumple los planes indicados" })
      .input(vehicleParams.extend(createServiceRecordSchema.shape))
      .output(serviceRecordDetailSchema),
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/service-records/{serviceRecordId}"), summary: "Una intervención, con su coste" })
      .input(recordParams)
      .output(serviceRecordDetailSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.record.update", since: 39 })
      .errors({ ...LOG_ERRORS, ...COST_LOCKED_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/vehicles/vehicles/{vehicleId}/service-records/{serviceRecordId}"), summary: "Cambia una intervención" })
      .input(recordParams.extend(updateServiceRecordSchema.shape))
      .output(serviceRecordDetailSchema),
    remove: base
      .meta({ module: "vehicles", permission: "vehicles.record.delete", since: 39 })
      .errors({ ...LOG_ERRORS, ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/vehicles/vehicles/{vehicleId}/service-records/{serviceRecordId}"), summary: "Borra una intervención: sus planes vuelven a la vez anterior" })
      .input(recordParams.extend(removeCostableSchema.shape))
      .output(deletedSchema),
  },
  inspections: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/inspections"), summary: "Inspecciones técnicas, de la más reciente a la más antigua" })
      .input(vehicleParams.extend(pageQuerySchema.shape))
      .output(pageOf(inspectionSchema)),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.record.create", since: 39 })
      .errors({ ...LOG_ERRORS })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/inspections"), successStatus: 201, summary: "Registra una inspección y fija la próxima" })
      .input(vehicleParams.extend(createInspectionSchema.shape))
      .output(inspectionDetailSchema),
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/inspections/{inspectionId}"), summary: "Una inspección, con su coste" })
      .input(inspectionParams)
      .output(inspectionDetailSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.record.update", since: 39 })
      .errors({ ...LOG_ERRORS, ...COST_LOCKED_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/vehicles/vehicles/{vehicleId}/inspections/{inspectionId}"), summary: "Cambia una inspección" })
      .input(inspectionParams.extend(updateInspectionSchema.shape))
      .output(inspectionDetailSchema),
    remove: base
      .meta({ module: "vehicles", permission: "vehicles.record.delete", since: 39 })
      .errors({ ...LOG_ERRORS, ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/vehicles/vehicles/{vehicleId}/inspections/{inspectionId}"), summary: "Borra una inspección, su lectura y su coste" })
      .input(inspectionParams.extend(removeCostableSchema.shape))
      .output(deletedSchema),
  },
  insurancePolicies: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/insurance-policies"), summary: "Pólizas, de la que termina más tarde a la más antigua" })
      .input(vehicleParams.extend(pageQuerySchema.shape))
      .output(pageOf(insurancePolicySchema)),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.record.create", since: 39 })
      .errors({ VEHICLE_ARCHIVED, SECTION_DISABLED })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/insurance-policies"), successStatus: 201, summary: "Registra una póliza" })
      .input(vehicleParams.extend(createPolicySchema.shape))
      .output(policyDetailSchema),
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/insurance-policies/{policyId}"), summary: "Una póliza, con su coste" })
      .input(policyParams)
      .output(policyDetailSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.record.update", since: 39 })
      .errors({ VEHICLE_ARCHIVED, ...COST_LOCKED_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/vehicles/vehicles/{vehicleId}/insurance-policies/{policyId}"), summary: "Cambia una póliza" })
      .input(policyParams.extend(updatePolicySchema.shape))
      .output(policyDetailSchema),
    remove: base
      .meta({ module: "vehicles", permission: "vehicles.record.delete", since: 39 })
      .errors({ VEHICLE_ARCHIVED, ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/vehicles/vehicles/{vehicleId}/insurance-policies/{policyId}"), summary: "Borra una póliza y su coste" })
      .input(policyParams.extend(removeCostableSchema.shape))
      .output(deletedSchema),
    renew: base
      .meta({ module: "vehicles", permission: "vehicles.record.create", since: 39 })
      .errors({ VEHICLE_ARCHIVED, SECTION_DISABLED })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/insurance-policies/{policyId}/renew"), successStatus: 201, summary: "Crea la póliza del periodo siguiente a partir de esta" })
      .input(policyParams.extend(renewPolicySchema.shape))
      .output(policyDetailSchema),
  },
  serviceTemplates: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/service-templates"), summary: "Mantenimientos habituales de un tipo de vehículo, con intervalos orientativos" })
      .input(householdParams.extend(serviceTemplateInputSchema.shape))
      .output(z.object({ items: z.array(serviceTemplateSchema) })),
  },
  issues: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/issues"), summary: "Averías: primero las que siguen sin resolver" })
      .input(vehicleParams.extend(pageQuerySchema.shape).extend(issueListInputSchema.shape))
      .output(pageOf(issueSchema)),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.log.create", since: 40, offline: true })
      .errors({ ...LOG_ERRORS })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/issues"), successStatus: 201, summary: "Apunta una avería y avisa (acepta un id de cliente)" })
      .input(vehicleParams.extend(createIssueSchema.shape))
      .output(issueWrittenSchema),
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/issues/{issueId}"), summary: "Una avería, con sus reparaciones" })
      .input(issueParams)
      .output(issueSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.log.manageOwn", since: 40 })
      .errors({ ...LOG_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/vehicles/vehicles/{vehicleId}/issues/{issueId}"), summary: "Cambia una avería o su estado" })
      .input(issueParams.extend(updateIssueSchema.shape))
      .output(issueWrittenSchema),
    remove: base
      .meta({ module: "vehicles", permission: "vehicles.log.manageOwn", since: 40 })
      .errors({ ...LOG_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/vehicles/vehicles/{vehicleId}/issues/{issueId}"), summary: "Borra una avería y su lectura; sus reparaciones se conservan" })
      .input(issueParams)
      .output(deletedSchema),
    addAttachment: base
      .meta({ module: "vehicles", permission: "vehicles.log.manageOwn", since: 40, offline: true })
      .errors({ VEHICLE_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/issues/{issueId}/attachments"), summary: "Enlaza una foto ya subida" })
      .input(issueParams.extend(addAttachmentSchema.shape))
      .output(issueSchema),
  },
  taxPayments: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/tax-payments"), summary: "Impuesto de circulación, del año más reciente al más antiguo" })
      .input(vehicleParams.extend(pageQuerySchema.shape))
      .output(pageOf(taxPaymentSchema)),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.record.create", since: 40 })
      .errors({ VEHICLE_ARCHIVED, SECTION_DISABLED, TAX_YEAR_EXISTS })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/tax-payments"), successStatus: 201, summary: "Apunta el impuesto de un año" })
      .input(vehicleParams.extend(createTaxPaymentSchema.shape))
      .output(taxPaidSchema),
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/tax-payments/{taxPaymentId}"), summary: "El impuesto de un año, con su coste" })
      .input(taxParams)
      .output(taxPaymentDetailSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.record.update", since: 40 })
      .errors({ VEHICLE_ARCHIVED, TAX_YEAR_EXISTS, ...COST_LOCKED_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/vehicles/vehicles/{vehicleId}/tax-payments/{taxPaymentId}"), summary: "Cambia el impuesto de un año o lo devuelve a pendiente" })
      .input(taxParams.extend(updateTaxPaymentSchema.shape))
      .output(taxPaymentDetailSchema),
    remove: base
      .meta({ module: "vehicles", permission: "vehicles.record.delete", since: 40 })
      .errors({ VEHICLE_ARCHIVED, ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/vehicles/vehicles/{vehicleId}/tax-payments/{taxPaymentId}"), summary: "Borra el impuesto de un año, su aviso y su coste" })
      .input(taxParams.extend(removeCostableSchema.shape))
      .output(deletedSchema),
    pay: base
      .meta({ module: "vehicles", permission: "vehicles.record.update", since: 40 })
      .errors({ VEHICLE_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/tax-payments/{taxPaymentId}/pay"), summary: "Lo marca como pagado y deja pendiente el del año siguiente. Repetirlo no cambia nada" })
      .input(taxParams.extend(payTaxSchema.shape))
      .output(taxPaidSchema),
  },
  fines: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/fines"), summary: "Multas, de la más reciente a la más antigua" })
      .input(vehicleParams.extend(pageQuerySchema.shape))
      .output(pageOf(fineSchema)),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.record.create", since: 40 })
      .errors({ VEHICLE_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/fines"), successStatus: 201, summary: "Apunta una multa pendiente" })
      .input(vehicleParams.extend(createFineSchema.shape))
      .output(fineDetailSchema),
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/fines/{fineId}"), summary: "Una multa, con su coste" })
      .input(fineParams)
      .output(fineDetailSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.record.update", since: 40 })
      .errors({ VEHICLE_ARCHIVED, ...COST_LOCKED_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/vehicles/vehicles/{vehicleId}/fines/{fineId}"), summary: "Cambia una multa o su estado" })
      .input(fineParams.extend(updateFineSchema.shape))
      .output(fineDetailSchema),
    remove: base
      .meta({ module: "vehicles", permission: "vehicles.record.delete", since: 40 })
      .errors({ VEHICLE_ARCHIVED, ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/vehicles/vehicles/{vehicleId}/fines/{fineId}"), summary: "Borra una multa, su aviso y su coste" })
      .input(fineParams.extend(removeCostableSchema.shape))
      .output(deletedSchema),
    pay: base
      .meta({ module: "vehicles", permission: "vehicles.record.update", since: 40 })
      .errors({ VEHICLE_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/fines/{fineId}/pay"), summary: "La marca como pagada y registra su coste. Repetirlo no cambia nada" })
      .input(fineParams.extend(payFineSchema.shape))
      .output(fineDetailSchema),
  },
  otherCosts: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/other-costs"), summary: "Otros costes, del más reciente al más antiguo" })
      .input(vehicleParams.extend(pageQuerySchema.shape))
      .output(pageOf(otherCostSchema)),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.record.create", since: 40 })
      .errors({ VEHICLE_ARCHIVED })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles/{vehicleId}/other-costs"), successStatus: 201, summary: "Apunta un aparcamiento, un peaje, un lavado…" })
      .input(vehicleParams.extend(createOtherCostSchema.shape))
      .output(otherCostDetailSchema),
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/other-costs/{otherCostId}"), summary: "Un coste, con su gasto" })
      .input(otherCostParams)
      .output(otherCostDetailSchema),
    update: base
      .meta({ module: "vehicles", permission: "vehicles.record.update", since: 40 })
      .errors({ VEHICLE_ARCHIVED, ...COST_LOCKED_ERRORS })
      .route({ method: "PATCH", path: householdRoute("/vehicles/vehicles/{vehicleId}/other-costs/{otherCostId}"), summary: "Cambia un coste" })
      .input(otherCostParams.extend(updateOtherCostSchema.shape))
      .output(otherCostDetailSchema),
    remove: base
      .meta({ module: "vehicles", permission: "vehicles.record.delete", since: 40 })
      .errors({ VEHICLE_ARCHIVED, ...COST_LOCKED_ERRORS })
      .route({ method: "DELETE", path: householdRoute("/vehicles/vehicles/{vehicleId}/other-costs/{otherCostId}"), summary: "Borra un coste y su gasto" })
      .input(otherCostParams.extend(removeCostableSchema.shape))
      .output(deletedSchema),
  },
  papers: {
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/papers"), summary: "Documentos del vehículo y ficheros de sus registros" })
      .input(vehicleParams)
      .output(papersSchema),
  },
  timeline: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/timeline"), summary: "Historial unificado, del más reciente al más antiguo" })
      .input(vehicleParams.extend(pageQuerySchema.shape).extend(timelineInputSchema.shape))
      .output(pageOf(timelineItemSchema)),
  },
  tco: {
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/tco"), summary: "Coste total de propiedad" })
      .input(vehicleParams.extend(tcoInputSchema.shape))
      .output(tcoSchema),
  },
  // El metadato lleva el permiso de lectura porque exportar vale también en un hogar archivado; el
  // servicio exige `vehicles.data.export`.
  exports: {
    download: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 40 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/export.csv"), outputStructure: "detailed", summary: "Repostajes o costes de un vehículo en CSV" })
      .input(vehicleParams.extend(exportVehicleInputSchema.shape))
      .output(exportVehicleOutputSchema),
  },
  costs: {
    get: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 39 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles/{vehicleId}/costs"), summary: "Costes por categoría y por mes, con los registros que los suman" })
      .input(vehicleParams.extend(costBreakdownInputSchema.shape))
      .output(costBreakdownSchema),
  },
};

export type VehiclesContract = typeof vehiclesContract;
