import { describe, expect, it } from "vitest";
import type { CarePlan, Deworming, PetDetail, Vaccination } from "../domain/types";
import { carePlanCreateInput, carePlanPreview, carePlanProblem, carePlanToDraft, carePlanUpdateInput, newCarePlanDraft } from "./use-care-plan-form";
import { dewormingUpdateInput, dewormingToDraft, matchingPlan, nextAfterRecord, selectablePlans, dewormingForm, typeDeworming, usualVet, vaccinationForm, vaccinationCreateInput, vaccinationProblem, vaccinationToDraft, vaccinationUpdateInput } from "./use-health-record-form";
import { newPetDraft, petCreateInput, petProblem, petToDraft, petUpdateInput } from "./use-pet-form";
import { visitForm, visitCreateInput, visitProblem, visitToDraft, visitUpdateInput, newVisitDraft, type VetVisitDetail } from "./use-visit-form";
import { newWeightDraft, weightInput, weightProblem } from "./use-weight-form";

const TODAY = "2026-12-22";
const plan = (overrides: Partial<CarePlan> = {}) =>
  ({ id: "cp1", petId: "p1", kind: "VACCINATION", name: "Vacuna A", intervalValue: 5, intervalUnit: "MONTH", isRequired: false, lastDoneOn: null, baselineDoneOn: null, nextDueDate: null, isDueDateManual: false, leadTimeDays: [14, 3], isActive: true, notes: null, ...overrides }) as CarePlan;
const pet = (overrides: Partial<PetDetail> = {}) => ({ ...newPetDraft(), id: "p1", name: "Nube", speciesKey: "dog", isNeutered: null, microchipNumber: null, primaryVetContactId: "c1", primaryVetContact: { id: "c1", name: "Clínica Sol", archived: false }, ...overrides }) as unknown as PetDetail;

describe("ficha", () => {
  it("RF-MAS-01 (formulario): bastan el nombre y la especie, y en el alta no viaja lo vacío", () => {
    const draft = newPetDraft();
    expect(petProblem(draft, TODAY)).toBe("name");
    expect(petCreateInput({ ...draft, name: " Nube " })).toEqual({ name: "Nube", speciesKey: "dog", sex: "UNKNOWN", isBirthDateApproximate: false });
    expect(petProblem({ ...draft, name: "Nube", speciesKey: "other" }, TODAY)).toBe("speciesCustom");
    expect(petProblem({ ...draft, name: "Nube", birthDate: "2026-12-23" }, TODAY)).toBe("birthDate");
  });

  it("RF-MAS-04 (formulario): el microchip se normaliza y uno imposible no se envía", () => {
    const draft = { ...newPetDraft(), name: "Nube", microchipNumber: "941 000 000 000 001" };
    expect(petProblem(draft, TODAY)).toBeNull();
    expect(petCreateInput(draft).microchipNumber).toBe("941000000000001");
    expect(petProblem({ ...draft, microchipNumber: "123" }, TODAY)).toBe("microchipNumber");
  });

  it("al editar solo viaja lo que cambia; vaciar un campo lo quita", () => {
    const saved = pet({ allergies: "Pollo" });
    const draft = petToDraft(saved);
    expect(petUpdateInput(draft, saved)).toEqual({});
    expect(petUpdateInput({ ...draft, allergies: "", name: "Bruma" }, saved)).toEqual({ allergies: null, name: "Bruma" });
  });
});

describe("pesaje", () => {
  it("RF-MAS-06 (formulario): peso válido y fecha que no es futura", () => {
    const draft = newWeightDraft(TODAY);
    expect(weightProblem(draft, "kg", TODAY)).toBe("weight");
    expect(weightProblem({ ...draft, weight: "7", measuredOn: "2026-12-23" }, "kg", TODAY)).toBe("measuredOn");
    expect(weightInput({ ...draft, weight: "7,25" }, "kg", "p1")).toEqual({ petId: "p1", weightGrams: 7_250, measuredOn: TODAY });
  });
});

describe("pauta", () => {
  it("RF-MAS-30 (formulario): sin periodicidad propuesta, y la próxima fecha sale de la última vez o de la puesta a mano", () => {
    const draft = newCarePlanDraft([14, 3]);
    expect(draft.interval).toBe("");
    expect(carePlanProblem({ ...draft, name: "Vacuna A" }, TODAY)).toBe("interval");
    const filled = { ...draft, name: "Vacuna A", interval: "5" };
    expect(carePlanPreview(filled)).toBeNull();
    expect(carePlanPreview({ ...filled, baselineDoneOn: "2026-10-31" })).toBe("2027-03-31");
    expect(carePlanPreview({ ...filled, baselineDoneOn: "2026-10-31", nextDueDate: "2027-01-10" })).toBe("2027-01-10");
    expect(carePlanCreateInput(filled, "p1")).toMatchObject({ petId: "p1", intervalValue: 5, intervalUnit: "MONTH", leadTimeDays: [14, 3], nextDueDate: null });
  });

  it("RF-MAS-30 (editar): sin cambios no se envía nada; la fecha calculada no se toma por una puesta a mano", () => {
    const saved = plan({ lastDoneOn: "2026-10-01", nextDueDate: "2027-03-01" });
    expect(carePlanUpdateInput(carePlanToDraft(saved), saved)).toEqual({});
    expect(carePlanPreview(carePlanToDraft(saved), saved)).toBe("2027-03-01");
    expect(carePlanPreview({ ...carePlanToDraft(saved), interval: "6" }, saved)).toBe("2027-04-01");
    // Su último registro llevaba «válida hasta»: cambiar la periodicidad no la mueve.
    const fixed = plan({ lastDoneOn: "2026-10-01", nextDueDate: "2027-09-15" });
    expect(carePlanPreview({ ...carePlanToDraft(fixed), interval: "6" }, fixed)).toBe("2027-09-15");
  });
});

describe("qué pauta cumple un registro", () => {
  const plans = [plan({ id: "b", name: "Vacuna B", nextDueDate: "2027-05-01" }), plan({ id: "a", name: "Vacuna Á", nextDueDate: "2027-01-01" }), plan({ id: "off", isActive: false }), plan({ id: "int", kind: "DEWORMING_INTERNAL", name: "Interna" }), plan({ id: "x", kind: "OTHER", name: "Otra cosa" })];

  it("RF-MAS-31 (qué pauta se propone): la de su tipo que antes vence; con un nombre escrito, solo la que se llama igual", () => {
    expect(matchingPlan(plans, ["VACCINATION"])?.id).toBe("a");
    expect(matchingPlan(plans, ["VACCINATION"], " vacuna a ")?.id).toBe("a");
    expect(matchingPlan(plans, ["VACCINATION"], "Vacuna C")).toBeNull();
    expect(matchingPlan([plans[4] as CarePlan], ["VACCINATION"])).toBeNull();
    expect(selectablePlans(plans, ["VACCINATION"], "off").map((item) => item.id)).toEqual(["b", "a", "off", "x"]);
  });

  it("RF-MAS-31 (la próxima fecha que se enseña): «válida hasta» manda y un registro antiguo no la mueve", () => {
    const target = plan({ lastDoneOn: "2026-10-01", nextDueDate: "2027-03-01" });
    expect(nextAfterRecord(target, TODAY, "")).toBe("2027-05-22");
    expect(nextAfterRecord(target, TODAY, "2028-01-01")).toBe("2028-01-01");
    expect(nextAfterRecord(target, "2026-01-01", "")).toBe("2027-03-01");
    expect(nextAfterRecord(target, "2026-01-01", "", true)).toBeNull();
  });

  it("la vacuna nace con la pauta y el veterinario habitual, y soltar la pauta se respeta", () => {
    const options = { today: TODAY, pet: pet(), plans };
    expect(vaccinationForm(options).draft).toMatchObject({ name: "Vacuna Á", carePlanId: "a", contactId: "c1" });
    expect(vaccinationForm({ ...options, planId: "b" }).draft).toMatchObject({ name: "Vacuna B", carePlanId: "b" });
    // Abierta desde su aviso, el nombre del producto no la suelta; quitarla a mano, sí.
    expect(vaccinationForm({ ...options, planId: "b" }, { name: "Producto X" }).draft).toMatchObject({ name: "Producto X", carePlanId: "b" });
    expect(vaccinationForm({ ...options, planId: "b" }, { name: "Producto X", carePlanId: null }).draft.carePlanId).toBeNull();
    expect(vaccinationForm(options, { name: "Vacuna C" }).draft.carePlanId).toBeNull();
    expect(vaccinationForm(options, { name: "Vacuna B" }).draft.carePlanId).toBe("b");
    const loose = vaccinationForm(options, { name: "Vacuna B", carePlanId: null });
    expect(loose.nextDueDate).toBeNull();
    expect(vaccinationCreateInput(loose.draft, "p1")).toEqual({ petId: "p1", name: "Vacuna B", administeredOn: TODAY, contactId: "c1" });
    expect(usualVet(pet({ primaryVetContact: { id: "c1", archived: true } as never }))).toBeNull();
  });

  it("al cambiar el tipo de desparasitación se suelta la pauta que ya no vale", () => {
    const options = { today: TODAY, pet: pet(), plans, unit: "kg", decimal: "," } as const;
    expect(dewormingForm(options).draft.carePlanId).toBe("int");
    const external = typeDeworming({ carePlanId: "int" }, { type: "EXTERNAL" });
    expect(dewormingForm(options, external).draft.carePlanId).toBeNull();
    expect(dewormingForm(options, typeDeworming(external, { type: "BOTH" })).draft.carePlanId).toBe("int");
    expect(typeDeworming({ carePlanId: null }, { form: "x" })).toEqual({ carePlanId: null, form: "x" });
  });

  it("RF-MAS-20 y RF-MAS-21 (editar en el formulario): fechas coherentes y solo lo que cambia", () => {
    const saved = { administeredOn: "2026-11-10", name: "Vacuna A", targets: ["X", "Y"], productName: null, manufacturer: null, batchNumber: "L1", validUntilDate: null, administeredBy: null, contactId: null, carePlanId: null, notes: null } as unknown as Vaccination;
    const draft = vaccinationToDraft(saved);
    expect(vaccinationUpdateInput(draft, saved)).toEqual({});
    expect(vaccinationUpdateInput({ ...draft, targets: "X", batchNumber: "" }, saved)).toEqual({ targets: ["X"], batchNumber: null });
    expect(vaccinationProblem({ ...draft, administeredOn: "2026-12-23" }, TODAY)).toBe("administeredOn");
    expect(vaccinationProblem({ ...draft, validUntilDate: "2026-11-09" }, TODAY)).toBe("validUntilDate");
    const deworming = { administeredOn: "2026-11-10", type: "INTERNAL", productName: "Producto A", form: null, weightGrams: 7_250, protectedUntilDate: null, contactId: null, carePlanId: null, notes: null } as unknown as Deworming;
    expect(dewormingUpdateInput(dewormingToDraft(deworming, "lb", ","), deworming, "lb")).toEqual({});
    expect(dewormingUpdateInput({ ...dewormingToDraft(deworming, "kg", ","), weight: "7,5" }, deworming, "kg")).toEqual({ weightGrams: 7_500 });
  });
});

describe("visita", () => {
  const visit = (overrides: Partial<VetVisitDetail> = {}) => ({ id: "vi1", petId: "p1", status: "SCHEDULED", visitDate: "2026-12-20", startTime: "10:30", reason: "CHECKUP", reasonText: null, contactId: "c1", vetName: null, notes: null, diagnosis: null, weightGrams: null, followUpDate: null, carePlanId: null, ...overrides }) as VetVisitDetail;
  const base = { today: TODAY, pet: pet(), plans: [plan({ id: "rev", kind: "CHECKUP", name: "Revisión" })], unit: "kg", decimal: "," } as const;

  it("RF-MAS-50 (formulario): la cita, de hoy en adelante, y sin lo que solo vale en una hecha", () => {
    const draft = { ...newVisitDraft(TODAY, "SCHEDULED"), diagnosis: "x", weight: "7" };
    expect(visitProblem(draft, "SCHEDULED", "kg", TODAY)).toBe("visitDate");
    expect(visitProblem({ ...draft, visitDate: "2026-12-21" }, "SCHEDULED", "kg", TODAY)).toBe("visitDate");
    expect(visitProblem({ ...draft, visitDate: "2026-12-21" }, "SCHEDULED", "kg", TODAY, "2026-12-21")).toBeNull();
    expect(visitCreateInput({ ...draft, visitDate: "2027-01-10", startTime: "10:30" }, "SCHEDULED", "p1", "kg", { amountCents: 100 })).toEqual({ petId: "p1", status: "SCHEDULED", visitDate: "2027-01-10", startTime: "10:30", reason: "CHECKUP" });
  });

  it("RF-MAS-51 (formulario): dar por hecha propone la pauta de revisión y solo envía lo nuevo", () => {
    const options = { ...base, mode: "COMPLETED", visit: visit(), completing: true } as const;
    expect(visitForm(options).draft).toMatchObject({ visitDate: "2026-12-20", carePlanId: "rev" });
    expect(visitForm(options).nextDueDate).toBe("2027-05-20");
    expect(visitUpdateInput(visitForm(options, { diagnosis: "Todo bien", weight: "7,25" }).draft, visit(), "COMPLETED", "kg", { amountCents: 6_000 })).toEqual({ diagnosis: "Todo bien", weightGrams: 7_250, carePlanId: "rev", cost: { amountCents: 6_000 } });
    expect(visitForm(options, { reason: "ILLNESS" }).draft.carePlanId).toBeNull();
  });

  it("una cita adelantada se da por hecha hoy, sin su hora; editarla no propone pauta", () => {
    const early = visitForm({ ...base, mode: "COMPLETED", visit: visit({ visitDate: "2027-01-10" }), completing: true });
    expect(early.draft).toMatchObject({ visitDate: TODAY, startTime: "" });
    const done = visit({ status: "COMPLETED" });
    const edit = visitForm({ ...base, mode: "COMPLETED", visit: done });
    expect(edit.draft.carePlanId).toBeNull();
    expect(visitUpdateInput(visitToDraft(done, "kg", ","), done, "COMPLETED", "kg")).toEqual({});
  });
});
