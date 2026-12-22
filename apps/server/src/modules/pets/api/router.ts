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
  },
  vaccinations: {
    list: api.pets.vaccinations.list.handler(({ input, context }) => listVaccinations(context.ctx, input, context.t)),
    create: api.pets.vaccinations.create.handler(({ input, context }) => createVaccination(context.ctx, input, context.t)),
    get: api.pets.vaccinations.get.handler(({ input, context }) => getVaccination(context.ctx, input, context.t)),
    update: api.pets.vaccinations.update.handler(({ input, context }) => updateVaccination(context.ctx, input, context.t)),
    remove: api.pets.vaccinations.remove.handler(({ input, context }) => removeVaccination(context.ctx, input, context.t)),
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
});
