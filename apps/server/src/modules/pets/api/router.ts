import { api } from "@/core/http";
import { logCare, undoCare } from "../server/care-logs.service";
import { createCarePlan, getCarePlan, listCarePlanTemplates, listCarePlans, removeCarePlan, updateCarePlan } from "../server/care-plans.service";
import { createCareTask, getCareTask, listCareTasks, removeCareTask, updateCareTask } from "../server/care-tasks.service";
import { createDeworming, getDeworming, listDewormings, removeDeworming, updateDeworming } from "../server/dewormings.service";
import { listDoses, logDose, undoDose } from "../server/doses.service";
import { locateEntity } from "../server/locate.service";
import { createMedication, finishMedication, getMedication, listMedications, pauseMedication, removeMedication, resumeMedication, updateMedication } from "../server/medications.service";
import { getPetCosts } from "../server/pet-costs.service";
import { createPet, getPet, listPets, setPetStatus, updatePet } from "../server/pets.service";
import { getSettings, updateSettings } from "../server/settings.service";
import { listTimeline } from "../server/timeline.service";
import { getToday } from "../server/today.service";
import { listUpcoming } from "../server/upcoming.service";
import { createVaccination, getVaccination, listVaccinations, removeVaccination, updateVaccination } from "../server/vaccinations.service";
import { cancelVisit, completeVisit, createVisit, getVisit, listVisits, removeVisit, updateVisit } from "../server/visits.service";
import { createWeight, listWeights, removeWeight } from "../server/weights.service";
import { listPolicies, createPolicy, getPolicy, updatePolicy, removePolicy, renewPolicy } from "../server/insurance.service";
import { listDiets, createDiet, getDiet, updateDiet, removeDiet } from "../server/diets.service";
import { listSupplies, createSupply, getSupply, updateSupply, removeSupply, requestRestock } from "../server/supplies.service";
import { listPurchases, createPurchase, getPurchase, removePurchase } from "../server/supply-purchases.service";
import { cancelService, listServices, createService, getService, updateService, removeService } from "../server/service-records.service";
import { getCostSummary } from "../server/cost-summary.service";
import { removePet } from "../server/pet-removal.service";
import { getHealthRecord, getCareSheet } from "../server/printables.service";
import { copyCarePlans } from "../server/copy-care-plans.service";
import { createVaccinations } from "../server/bulk-vaccinations.service";

// Implementación del contrato del módulo. Un manejador no contiene lógica: llama a un servicio. Si falta
// un procedimiento del contrato, este fichero no compila.
export const petsRouter = api.pets.router({
  settings: {
    get: api.pets.settings.get.handler(({ context }) => getSettings(context.ctx)),
    update: api.pets.settings.update.handler(({ input, context }) => updateSettings(context.ctx, input)),
  },
  entities: {
    locate: api.pets.entities.locate.handler(({ input, context }) => locateEntity(context.ctx, input, context.t)),
  },
  pets: {
    list: api.pets.pets.list.handler(({ input, context }) => listPets(context.ctx, input, context.t)),
    create: api.pets.pets.create.handler(({ input, context }) => createPet(context.ctx, input, context.t)),
    get: api.pets.pets.get.handler(({ input, context }) => getPet(context.ctx, input, context.t)),
    update: api.pets.pets.update.handler(({ input, context }) => updatePet(context.ctx, input, context.t)),
    setStatus: api.pets.pets.setStatus.handler(({ input, context }) => setPetStatus(context.ctx, input, context.t)),
    timeline: api.pets.pets.timeline.handler(({ input, context }) => listTimeline(context.ctx, input, context.t)),
    costs: api.pets.pets.costs.handler(({ input, context }) => getPetCosts(context.ctx, input, context.t)),
    remove: api.pets.pets.remove.handler(({ input, context }) => removePet(context.ctx, input, context.t)),
    healthRecord: api.pets.pets.healthRecord.handler(({ input, context }) => getHealthRecord(context.ctx, input, context.t)),
    careSheet: api.pets.pets.careSheet.handler(({ input, context }) => getCareSheet(context.ctx, input, context.t)),
  },
  weights: {
    list: api.pets.weights.list.handler(({ input, context }) => listWeights(context.ctx, input, context.t)),
    create: api.pets.weights.create.handler(({ input, context }) => createWeight(context.ctx, input, context.t)),
    remove: api.pets.weights.remove.handler(({ input, context }) => removeWeight(context.ctx, input, context.t)),
  },
  carePlanTemplates: {
    list: api.pets.carePlanTemplates.list.handler(({ input, context }) => listCarePlanTemplates(context.ctx, input, context.t)),
  },
  carePlans: {
    list: api.pets.carePlans.list.handler(({ input, context }) => listCarePlans(context.ctx, input, context.t)),
    create: api.pets.carePlans.create.handler(({ input, context }) => createCarePlan(context.ctx, input, context.t)),
    get: api.pets.carePlans.get.handler(({ input, context }) => getCarePlan(context.ctx, input, context.t)),
    update: api.pets.carePlans.update.handler(({ input, context }) => updateCarePlan(context.ctx, input, context.t)),
    remove: api.pets.carePlans.remove.handler(({ input, context }) => removeCarePlan(context.ctx, input, context.t)),
    copy: api.pets.carePlans.copy.handler(({ input, context }) => copyCarePlans(context.ctx, input, context.t)),
  },
  vaccinations: {
    list: api.pets.vaccinations.list.handler(({ input, context }) => listVaccinations(context.ctx, input, context.t)),
    create: api.pets.vaccinations.create.handler(({ input, context }) => createVaccination(context.ctx, input, context.t)),
    get: api.pets.vaccinations.get.handler(({ input, context }) => getVaccination(context.ctx, input, context.t)),
    update: api.pets.vaccinations.update.handler(({ input, context }) => updateVaccination(context.ctx, input, context.t)),
    remove: api.pets.vaccinations.remove.handler(({ input, context }) => removeVaccination(context.ctx, input, context.t)),
    createMany: api.pets.vaccinations.createMany.handler(({ input, context }) => createVaccinations(context.ctx, input, context.t)),
  },
  dewormings: {
    list: api.pets.dewormings.list.handler(({ input, context }) => listDewormings(context.ctx, input, context.t)),
    create: api.pets.dewormings.create.handler(({ input, context }) => createDeworming(context.ctx, input, context.t)),
    get: api.pets.dewormings.get.handler(({ input, context }) => getDeworming(context.ctx, input, context.t)),
    update: api.pets.dewormings.update.handler(({ input, context }) => updateDeworming(context.ctx, input, context.t)),
    remove: api.pets.dewormings.remove.handler(({ input, context }) => removeDeworming(context.ctx, input, context.t)),
  },
  medications: {
    list: api.pets.medications.list.handler(({ input, context }) => listMedications(context.ctx, input, context.t)),
    create: api.pets.medications.create.handler(({ input, context }) => createMedication(context.ctx, input, context.t)),
    get: api.pets.medications.get.handler(({ input, context }) => getMedication(context.ctx, input, context.t)),
    update: api.pets.medications.update.handler(({ input, context }) => updateMedication(context.ctx, input, context.t)),
    remove: api.pets.medications.remove.handler(({ input, context }) => removeMedication(context.ctx, input, context.t)),
    pause: api.pets.medications.pause.handler(({ input, context }) => pauseMedication(context.ctx, input, context.t)),
    resume: api.pets.medications.resume.handler(({ input, context }) => resumeMedication(context.ctx, input, context.t)),
    finish: api.pets.medications.finish.handler(({ input, context }) => finishMedication(context.ctx, input, context.t)),
  },
  medicationDoses: {
    list: api.pets.medicationDoses.list.handler(({ input, context }) => listDoses(context.ctx, input, context.t)),
    create: api.pets.medicationDoses.create.handler(({ input, context }) => logDose(context.ctx, input, context.t)),
    remove: api.pets.medicationDoses.remove.handler(({ input, context }) => undoDose(context.ctx, input, context.t)),
  },
  visits: {
    list: api.pets.visits.list.handler(({ input, context }) => listVisits(context.ctx, input, context.t)),
    create: api.pets.visits.create.handler(({ input, context }) => createVisit(context.ctx, input, context.t)),
    get: api.pets.visits.get.handler(({ input, context }) => getVisit(context.ctx, input, context.t)),
    update: api.pets.visits.update.handler(({ input, context }) => updateVisit(context.ctx, input, context.t)),
    remove: api.pets.visits.remove.handler(({ input, context }) => removeVisit(context.ctx, input, context.t)),
    complete: api.pets.visits.complete.handler(({ input, context }) => completeVisit(context.ctx, input, context.t)),
    cancel: api.pets.visits.cancel.handler(({ input, context }) => cancelVisit(context.ctx, input, context.t)),
  },
  careTasks: {
    list: api.pets.careTasks.list.handler(({ input, context }) => listCareTasks(context.ctx, input, context.t)),
    create: api.pets.careTasks.create.handler(({ input, context }) => createCareTask(context.ctx, input, context.t)),
    get: api.pets.careTasks.get.handler(({ input, context }) => getCareTask(context.ctx, input, context.t)),
    update: api.pets.careTasks.update.handler(({ input, context }) => updateCareTask(context.ctx, input, context.t)),
    remove: api.pets.careTasks.remove.handler(({ input, context }) => removeCareTask(context.ctx, input, context.t)),
  },
  careLogs: {
    create: api.pets.careLogs.create.handler(({ input, context }) => logCare(context.ctx, input, context.t)),
    remove: api.pets.careLogs.remove.handler(({ input, context }) => undoCare(context.ctx, input, context.t)),
  },
  today: {
    get: api.pets.today.get.handler(({ input, context }) => getToday(context.ctx, input, context.t)),
  },
  upcoming: {
    list: api.pets.upcoming.list.handler(({ input, context }) => listUpcoming(context.ctx, input, context.t)),
  },
  insurancePolicies: {
    list: api.pets.insurancePolicies.list.handler(({ input, context }) => listPolicies(context.ctx, input, context.t)),
    create: api.pets.insurancePolicies.create.handler(({ input, context }) => createPolicy(context.ctx, input, context.t)),
    get: api.pets.insurancePolicies.get.handler(({ input, context }) => getPolicy(context.ctx, input, context.t)),
    update: api.pets.insurancePolicies.update.handler(({ input, context }) => updatePolicy(context.ctx, input, context.t)),
    remove: api.pets.insurancePolicies.remove.handler(({ input, context }) => removePolicy(context.ctx, input, context.t)),
    renew: api.pets.insurancePolicies.renew.handler(({ input, context }) => renewPolicy(context.ctx, input, context.t)),
  },
  diets: {
    list: api.pets.diets.list.handler(({ input, context }) => listDiets(context.ctx, input, context.t)),
    create: api.pets.diets.create.handler(({ input, context }) => createDiet(context.ctx, input, context.t)),
    get: api.pets.diets.get.handler(({ input, context }) => getDiet(context.ctx, input, context.t)),
    update: api.pets.diets.update.handler(({ input, context }) => updateDiet(context.ctx, input, context.t)),
    remove: api.pets.diets.remove.handler(({ input, context }) => removeDiet(context.ctx, input, context.t)),
  },
  supplies: {
    list: api.pets.supplies.list.handler(({ input, context }) => listSupplies(context.ctx, input, context.t)),
    create: api.pets.supplies.create.handler(({ input, context }) => createSupply(context.ctx, input, context.t)),
    get: api.pets.supplies.get.handler(({ input, context }) => getSupply(context.ctx, input, context.t)),
    update: api.pets.supplies.update.handler(({ input, context }) => updateSupply(context.ctx, input, context.t)),
    remove: api.pets.supplies.remove.handler(({ input, context }) => removeSupply(context.ctx, input, context.t)),
    requestRestock: api.pets.supplies.requestRestock.handler(({ input, context }) => requestRestock(context.ctx, input, context.t)),
  },
  supplyPurchases: {
    list: api.pets.supplyPurchases.list.handler(({ input, context }) => listPurchases(context.ctx, input, context.t)),
    create: api.pets.supplyPurchases.create.handler(({ input, context }) => createPurchase(context.ctx, input, context.t)),
    get: api.pets.supplyPurchases.get.handler(({ input, context }) => getPurchase(context.ctx, input, context.t)),
    remove: api.pets.supplyPurchases.remove.handler(({ input, context }) => removePurchase(context.ctx, input, context.t)),
  },
  serviceRecords: {
    list: api.pets.serviceRecords.list.handler(({ input, context }) => listServices(context.ctx, input, context.t)),
    create: api.pets.serviceRecords.create.handler(({ input, context }) => createService(context.ctx, input, context.t)),
    get: api.pets.serviceRecords.get.handler(({ input, context }) => getService(context.ctx, input, context.t)),
    update: api.pets.serviceRecords.update.handler(({ input, context }) => updateService(context.ctx, input, context.t)),
    cancel: api.pets.serviceRecords.cancel.handler(({ input, context }) => cancelService(context.ctx, input, context.t)),
    remove: api.pets.serviceRecords.remove.handler(({ input, context }) => removeService(context.ctx, input, context.t)),
  },
  costs: {
    summary: api.pets.costs.summary.handler(({ input, context }) => getCostSummary(context.ctx, input, context.t)),
  },
});
