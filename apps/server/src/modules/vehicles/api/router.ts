import { api } from "@/core/http";
import { getCosts } from "../server/costs-summary.service";
import { exportVehicle } from "../server/csv-export.service";
import { createFine, getFine, listFines, payFine, removeFine, updateFine } from "../server/fines.service";
import { createInspection, getInspection, listInspections, removeInspection, updateInspection } from "../server/inspections.service";
import { createPolicy, getPolicy, listPolicies, removePolicy, renewPolicy, updatePolicy } from "../server/insurance.service";
import { addIssueAttachment, createIssue, getIssue, listIssues, removeIssue, updateIssue } from "../server/issues.service";
import { locateEntity } from "../server/locate.service";
import { createReading, listReadings, removeReading, replaceOdometer, updateReading } from "../server/odometer.service";
import { createOtherCost, getOtherCost, listOtherCosts, removeOtherCost, updateOtherCost } from "../server/other-costs.service";
import { getOverview } from "../server/overview.service";
import { getPapers } from "../server/papers.service";
import { addRefuelAttachment, createRefuel, getConsumption, getRefuel, listRefuels, removeRefuel, updateRefuel } from "../server/refuels.service";
import { createPlan, listPlans, removePlan, updatePlan } from "../server/service-plans.service";
import { createServiceRecord, getServiceRecord, listServiceRecords, removeServiceRecord, updateServiceRecord } from "../server/service-records.service";
import { listTemplates } from "../server/service-templates.service";
import { getSettings, updateSettings } from "../server/settings.service";
import { createTax, getTax, listTaxes, payTax, removeTax, updateTax } from "../server/taxes.service";
import { getTco } from "../server/tco.service";
import { listTimeline } from "../server/timeline.service";
import { archiveVehicle, createVehicle, getVehicle, listVehicles, removeVehicle, replaceDrivers, restoreVehicle, updateVehicle } from "../server/vehicles.service";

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
    remove: api.vehicles.vehicles.remove.handler(({ input, context }) => removeVehicle(context.ctx, input, context.t)),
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
  serviceTemplates: {
    list: api.vehicles.serviceTemplates.list.handler(({ input, context }) => listTemplates(context.ctx, input, context.t)),
  },
  issues: {
    list: api.vehicles.issues.list.handler(({ input, context }) => listIssues(context.ctx, input, context.t)),
    create: api.vehicles.issues.create.handler(({ input, context }) => createIssue(context.ctx, input, context.t)),
    get: api.vehicles.issues.get.handler(({ input, context }) => getIssue(context.ctx, input, context.t)),
    update: api.vehicles.issues.update.handler(({ input, context }) => updateIssue(context.ctx, input, context.t)),
    remove: api.vehicles.issues.remove.handler(({ input, context }) => removeIssue(context.ctx, input, context.t)),
    addAttachment: api.vehicles.issues.addAttachment.handler(({ input, context }) => addIssueAttachment(context.ctx, input, context.t)),
  },
  taxPayments: {
    list: api.vehicles.taxPayments.list.handler(({ input, context }) => listTaxes(context.ctx, input, context.t)),
    create: api.vehicles.taxPayments.create.handler(({ input, context }) => createTax(context.ctx, input, context.t)),
    get: api.vehicles.taxPayments.get.handler(({ input, context }) => getTax(context.ctx, input, context.t)),
    update: api.vehicles.taxPayments.update.handler(({ input, context }) => updateTax(context.ctx, input, context.t)),
    remove: api.vehicles.taxPayments.remove.handler(({ input, context }) => removeTax(context.ctx, input, context.t)),
    pay: api.vehicles.taxPayments.pay.handler(({ input, context }) => payTax(context.ctx, input, context.t)),
  },
  fines: {
    list: api.vehicles.fines.list.handler(({ input, context }) => listFines(context.ctx, input, context.t)),
    create: api.vehicles.fines.create.handler(({ input, context }) => createFine(context.ctx, input, context.t)),
    get: api.vehicles.fines.get.handler(({ input, context }) => getFine(context.ctx, input, context.t)),
    update: api.vehicles.fines.update.handler(({ input, context }) => updateFine(context.ctx, input, context.t)),
    remove: api.vehicles.fines.remove.handler(({ input, context }) => removeFine(context.ctx, input, context.t)),
    pay: api.vehicles.fines.pay.handler(({ input, context }) => payFine(context.ctx, input, context.t)),
  },
  otherCosts: {
    list: api.vehicles.otherCosts.list.handler(({ input, context }) => listOtherCosts(context.ctx, input, context.t)),
    create: api.vehicles.otherCosts.create.handler(({ input, context }) => createOtherCost(context.ctx, input, context.t)),
    get: api.vehicles.otherCosts.get.handler(({ input, context }) => getOtherCost(context.ctx, input, context.t)),
    update: api.vehicles.otherCosts.update.handler(({ input, context }) => updateOtherCost(context.ctx, input, context.t)),
    remove: api.vehicles.otherCosts.remove.handler(({ input, context }) => removeOtherCost(context.ctx, input, context.t)),
  },
  papers: {
    get: api.vehicles.papers.get.handler(({ input, context }) => getPapers(context.ctx, input, context.t)),
  },
  timeline: {
    list: api.vehicles.timeline.list.handler(({ input, context }) => listTimeline(context.ctx, input, context.t)),
  },
  tco: {
    get: api.vehicles.tco.get.handler(({ input, context }) => getTco(context.ctx, input, context.t)),
  },
  exports: {
    download: api.vehicles.exports.download.handler(({ input, context }) => exportVehicle(context.ctx, input, context.t)),
  },
  costs: {
    get: api.vehicles.costs.get.handler(({ input, context }) => getCosts(context.ctx, input, context.t)),
  },
});
