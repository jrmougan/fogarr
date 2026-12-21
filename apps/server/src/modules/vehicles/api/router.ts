import { api } from "@/core/http";
import { getCosts } from "../server/costs-summary.service";
import { createInspection, getInspection, listInspections, removeInspection, updateInspection } from "../server/inspections.service";
import { createPolicy, getPolicy, listPolicies, removePolicy, renewPolicy, updatePolicy } from "../server/insurance.service";
import { locateEntity } from "../server/locate.service";
import { createReading, listReadings, removeReading, replaceOdometer, updateReading } from "../server/odometer.service";
import { getOverview } from "../server/overview.service";
import { addRefuelAttachment, createRefuel, getConsumption, getRefuel, listRefuels, removeRefuel, updateRefuel } from "../server/refuels.service";
import { createPlan, listPlans, removePlan, updatePlan } from "../server/service-plans.service";
import { createServiceRecord, getServiceRecord, listServiceRecords, removeServiceRecord, updateServiceRecord } from "../server/service-records.service";
import { getSettings, updateSettings } from "../server/settings.service";
import { archiveVehicle, createVehicle, getVehicle, listVehicles, replaceDrivers, restoreVehicle, updateVehicle } from "../server/vehicles.service";

// Implementación del contrato del módulo. Un manejador no contiene lógica: llama a un
// servicio. Si falta un procedimiento del contrato, este fichero no compila.
export const vehiclesRouter = api.vehicles.router({
  overview: {
    get: api.vehicles.overview.get.handler(({ input, context }) => getOverview(context.ctx, input, context.t)),
  },
  settings: {
    get: api.vehicles.settings.get.handler(({ context }) => getSettings(context.ctx)),
    update: api.vehicles.settings.update.handler(({ input, context }) => updateSettings(context.ctx, input)),
  },
  entities: {
    locate: api.vehicles.entities.locate.handler(({ input, context }) => locateEntity(context.ctx, input, context.t)),
  },
  vehicles: {
    list: api.vehicles.vehicles.list.handler(({ input, context }) => listVehicles(context.ctx, input, context.t)),
    create: api.vehicles.vehicles.create.handler(({ input, context }) => createVehicle(context.ctx, input, context.t)),
    get: api.vehicles.vehicles.get.handler(({ input, context }) => getVehicle(context.ctx, input, context.t)),
    update: api.vehicles.vehicles.update.handler(({ input, context }) => updateVehicle(context.ctx, input, context.t)),
    archive: api.vehicles.vehicles.archive.handler(({ input, context }) => archiveVehicle(context.ctx, input, context.t)),
    restore: api.vehicles.vehicles.restore.handler(({ input, context }) => restoreVehicle(context.ctx, input, context.t)),
  },
  drivers: {
    replace: api.vehicles.drivers.replace.handler(({ input, context }) => replaceDrivers(context.ctx, input, context.t)),
  },
  odometerReadings: {
    list: api.vehicles.odometerReadings.list.handler(({ input, context }) => listReadings(context.ctx, input, context.t)),
    create: api.vehicles.odometerReadings.create.handler(({ input, context }) => createReading(context.ctx, input, context.t)),
    replaceOdometer: api.vehicles.odometerReadings.replaceOdometer.handler(({ input, context }) => replaceOdometer(context.ctx, input, context.t)),
    update: api.vehicles.odometerReadings.update.handler(({ input, context }) => updateReading(context.ctx, input, context.t)),
    remove: api.vehicles.odometerReadings.remove.handler(({ input, context }) => removeReading(context.ctx, input, context.t)),
  },
  refuels: {
    list: api.vehicles.refuels.list.handler(({ input, context }) => listRefuels(context.ctx, input, context.t)),
    create: api.vehicles.refuels.create.handler(({ input, context }) => createRefuel(context.ctx, input, context.t)),
    get: api.vehicles.refuels.get.handler(({ input, context }) => getRefuel(context.ctx, input, context.t)),
    update: api.vehicles.refuels.update.handler(({ input, context }) => updateRefuel(context.ctx, input, context.t)),
    remove: api.vehicles.refuels.remove.handler(({ input, context }) => removeRefuel(context.ctx, input, context.t)),
    addAttachment: api.vehicles.refuels.addAttachment.handler(({ input, context }) => addRefuelAttachment(context.ctx, input, context.t)),
  },
  consumption: {
    get: api.vehicles.consumption.get.handler(({ input, context }) => getConsumption(context.ctx, input, context.t)),
  },
  servicePlans: {
    list: api.vehicles.servicePlans.list.handler(({ input, context }) => listPlans(context.ctx, input, context.t)),
    create: api.vehicles.servicePlans.create.handler(({ input, context }) => createPlan(context.ctx, input, context.t)),
    update: api.vehicles.servicePlans.update.handler(({ input, context }) => updatePlan(context.ctx, input, context.t)),
    remove: api.vehicles.servicePlans.remove.handler(({ input, context }) => removePlan(context.ctx, input, context.t)),
  },
  serviceRecords: {
    list: api.vehicles.serviceRecords.list.handler(({ input, context }) => listServiceRecords(context.ctx, input, context.t)),
    create: api.vehicles.serviceRecords.create.handler(({ input, context }) => createServiceRecord(context.ctx, input, context.t)),
    get: api.vehicles.serviceRecords.get.handler(({ input, context }) => getServiceRecord(context.ctx, input, context.t)),
    update: api.vehicles.serviceRecords.update.handler(({ input, context }) => updateServiceRecord(context.ctx, input, context.t)),
    remove: api.vehicles.serviceRecords.remove.handler(({ input, context }) => removeServiceRecord(context.ctx, input, context.t)),
  },
  inspections: {
    list: api.vehicles.inspections.list.handler(({ input, context }) => listInspections(context.ctx, input, context.t)),
    create: api.vehicles.inspections.create.handler(({ input, context }) => createInspection(context.ctx, input, context.t)),
    get: api.vehicles.inspections.get.handler(({ input, context }) => getInspection(context.ctx, input, context.t)),
    update: api.vehicles.inspections.update.handler(({ input, context }) => updateInspection(context.ctx, input, context.t)),
    remove: api.vehicles.inspections.remove.handler(({ input, context }) => removeInspection(context.ctx, input, context.t)),
  },
  insurancePolicies: {
    list: api.vehicles.insurancePolicies.list.handler(({ input, context }) => listPolicies(context.ctx, input, context.t)),
    create: api.vehicles.insurancePolicies.create.handler(({ input, context }) => createPolicy(context.ctx, input, context.t)),
    get: api.vehicles.insurancePolicies.get.handler(({ input, context }) => getPolicy(context.ctx, input, context.t)),
    update: api.vehicles.insurancePolicies.update.handler(({ input, context }) => updatePolicy(context.ctx, input, context.t)),
    remove: api.vehicles.insurancePolicies.remove.handler(({ input, context }) => removePolicy(context.ctx, input, context.t)),
    renew: api.vehicles.insurancePolicies.renew.handler(({ input, context }) => renewPolicy(context.ctx, input, context.t)),
  },
  costs: {
    get: api.vehicles.costs.get.handler(({ input, context }) => getCosts(context.ctx, input, context.t)),
  },
});
