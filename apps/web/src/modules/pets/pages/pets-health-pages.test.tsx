import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/testing/render";
import { carePlan, conflict, contact, created, daysFromToday, deworming, fakeServer, household, limited, page, pet, petCosts, settings, timelineItem, TODAY, upcoming, vaccination, visitCost, weight, without } from "../testing/fixtures";
import { CarePlanNewPage, CarePlanPage } from "./care-plan-pages";
import { DewormingNewPage, VaccinationNewPage, VaccinationPage } from "./health-record-pages";
import { PetDetailPage, RecordRedirectPage } from "./pet-detail-page";
import { PetEditPage, PetNewPage } from "./pet-form-pages";
import { parseNewVisitSearch, parsePetSearch } from "./search";
import { PetsSettingsPage } from "./settings-page";
import { WeightsPage } from "./weights-page";

// La ficha y la salud, con los hooks y los textos de verdad.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const nothing = () => undefined;
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string | RegExp) => userEvent.click(await button(name));
const click = async (testId: string) => userEvent.click(await screen.findByTestId(testId));
const fill = async (label: string | RegExp, value: string) => fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const valueOf = async (label: string | RegExp) => ((await screen.findByLabelText(label)) as HTMLInputElement).value;
const save = () => press("Guardar");
const formError = async () => (await screen.findByTestId("pets-form-error")).textContent;
const withPet = (overrides: Parameters<typeof pet>[0]) => ({ "GET /pets/pets/p1": () => Response.json(pet(overrides)) });
const record = { petId: "p1", onSaved: nothing, onClose: nothing };
const detail = (tab: "summary" | "health" | "care" | "papers" | "costs" = "summary", view = household()) => <PetDetailPage household={view} petId="p1" tab={tab} onTab={nothing} />;
beforeEach(() => window.localStorage.clear());

describe("alta y edición", () => {
  it("RF-MAS-01 y RF-MAS-32 (alta en la web): tres pasos, sin sugerir ninguna vacuna; si falla una pauta, reintentar no crea otra mascota", async () => {
    const onSaved = vi.fn();
    let plans = 0;
    const server = fakeServer({ "POST /pets/pets": () => created(pet()), "POST /pets/care-plans": () => (++plans === 1 ? conflict("INTERNAL_SERVER_ERROR", undefined, 500) : created(carePlan())) });
    await renderWithApp(<PetNewPage household={household()} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await press("Siguiente");
    expect(await formError()).toContain("nombre");
    await fill("Nombre", "Nube");
    await press("Siguiente");
    expect((await screen.findByTestId("pet-step")).textContent).toContain("2 de 3");
    expect(screen.getByText(/Comprueba la normativa de tu comunidad/)).toBeTruthy();
    await fill(/microchip/, "12");
    await press("Siguiente");
    expect(await formError()).toContain("microchip");
    await fill(/microchip/, "941 000 000 000 001");
    await press("Siguiente");
    expect(screen.queryByTestId("pet-plans")).toBeNull();
    await click("pet-plan-new");
    expect(await valueOf("Nombre")).toBe("");
    expect(await valueOf("Cada")).toBe("");
    await fill("Nombre", "Vacuna A");
    await fill("Cada", "5");
    await click("pet-plan-add");
    await save();
    await screen.findByTestId("pets-form-error");
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("p1"));
    expect(server.writes.map(([key]) => key)).toEqual(["POST /pets/pets", "POST /pets/care-plans", "POST /pets/care-plans"]);
    expect(server.writes[0]?.[1]).toMatchObject({ name: "Nube", speciesKey: "dog", microchipNumber: "941000000000001" });
    expect(server.writes[1]?.[1]).toMatchObject({ petId: "p1", name: "Vacuna A", intervalValue: 5, intervalUnit: "MONTH" });
  });

  it("RF-MAS-01 (guardar en el primer paso): bastan el nombre y la especie", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ "POST /pets/pets": () => created(pet()) });
    await renderWithApp(<PetNewPage household={household()} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await fill("Nombre", "Nube");
    await click("pet-save-now");
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("p1"));
  });

  it("RF-MAS-07 (web): registrar un fallecimiento dice antes qué se detiene; marcarla como perdida, que todo sigue", async () => {
    const onStatus = vi.fn();
    const server = fakeServer({ "PUT /pets/pets/p1/status": () => Response.json(pet({ status: "DECEASED" })) });
    await renderWithApp(<PetEditPage household={household()} petId="p1" onSaved={nothing} onCancel={nothing} onStatus={onStatus} />, { fetch: server.fetch });
    await click("pet-status-LOST");
    expect((await screen.findByTestId("pet-status-effects")).textContent).toContain("continúan");
    await click("pet-status-DECEASED");
    const effects = await screen.findByTestId("pet-status-effects");
    expect(effects.textContent).toMatch(/avisos.*pautas.*medicación.*rutinas.*documentos/);
    expect(server.writes).toEqual([]);
    fireEvent.click(within(effects.closest("dialog") as HTMLElement).getByRole("button", { name: "Ha fallecido", hidden: true }));
    await waitFor(() => expect(onStatus).toHaveBeenCalledWith("DECEASED"));
    expect(server.writes).toEqual([["PUT /pets/pets/p1/status", { status: "DECEASED", statusDate: TODAY }]]);
  });

  it("RF-MAS-08 (editar): solo viaja lo que cambia y un error del servidor se dice", async () => {
    const server = fakeServer({ "PATCH /pets/pets/p1": () => conflict("PET_MICROCHIP_DUPLICATED", undefined, 422) });
    await renderWithApp(<PetEditPage household={household()} petId="p1" onSaved={nothing} onCancel={nothing} onStatus={nothing} />, { fetch: server.fetch });
    await fill("Alergias", "Pollo");
    await save();
    // El servidor ya manda el texto traducido.
    expect(await formError()).toBe("PET_MICROCHIP_DUPLICATED");
    expect(server.writes).toEqual([["PATCH /pets/pets/p1", { allergies: "Pollo" }]]);
  });
});

describe("ficha", () => {
  it("RF-MAS-08 y RF-MAS-61 (cabecera): alergias, enfermedades crónicas, llamar al veterinario, pasaporte y cartilla, a la vista", async () => {
    const server = fakeServer(withPet({ allergies: "Pollo", chronicConditions: "Una crónica", primaryVetContactId: "c1", primaryVetContact: contact(), passportDocumentId: "d1", healthBookletDocumentId: "d2", weightGrams: 7_250, weighedOn: "2026-11-20" }));
    await renderWithApp(detail(), { fetch: server.fetch });
    const alerts = await screen.findByTestId("pet-alerts");
    expect(alerts.textContent).toContain("Pollo");
    expect(alerts.textContent).toContain("Una crónica");
    expect(screen.getByTestId("contact-call").getAttribute("href")).toBe("tel:600111222");
    expect(screen.getByTestId("pet-passport").getAttribute("href")).toContain("open=d1");
    expect(screen.getByTestId("pet-booklet").getAttribute("href")).toContain("open=d2");
    expect(screen.getByTestId("pet-weight").textContent).toContain("7,25 kg");
  });

  it("RF-MAS-04 y RF-MAS-120 (ficha): recuerda la identificación que falta y enseña lo próximo", async () => {
    const server = fakeServer(withPet({ missingIdentification: true, microchipNumber: null, upcoming: [upcoming({ status: "OVERDUE", dueDate: daysFromToday(-3), isRequired: true })] }));
    await renderWithApp(detail(), { fetch: server.fetch });
    expect((await screen.findByTestId("pet-missing-identification")).textContent).toContain("Comprueba la normativa de tu comunidad o pregunta a tu veterinario");
    const due = screen.getByTestId("due-row");
    expect(due.textContent).toContain("Vencido");
    expect(due.textContent).toContain("Obligatoria en tu zona");
  });

  it("RF-MAS-07 (solo consulta): una mascota que ya no está no ofrece ningún cuidado nuevo", async () => {
    const server = fakeServer({ ...withPet({ status: "DECEASED", statusDate: "2026-12-01" }), "GET /pets/care-plans": () => page([carePlan({ isActive: false })]), "GET /pets/pets/p1/timeline": () => page([timelineItem()]) });
    await renderWithApp(detail("health"), { fetch: server.fetch });
    await screen.findByTestId("timeline-item");
    expect(screen.getByTestId("pet-status").textContent).toContain("Fallecida");
    for (const id of ["health-actions", "care-plan-new", "care-plan-record", "medication-new"]) expect(screen.queryByTestId(id)).toBeNull();
  });

  it("sin permiso no hay pestañas de salud ni de costes", async () => {
    await renderWithApp(detail("costs", without("pets.health.read", "pets.cost.read")), { fetch: fakeServer().fetch });
    await screen.findByTestId("summary-tab");
    expect(screen.queryByTestId("pet-tab-health")).toBeNull();
    expect(screen.queryByTestId("pet-tab-costs")).toBeNull();
    expect(screen.getByTestId("pet-tab-papers")).toBeTruthy();
  });

  it("RF-MAS-22 (web): la cartilla se filtra por varios tipos y cada registro abre su pantalla", async () => {
    const server = fakeServer({ "GET /pets/pets/p1/timeline": () => page([timelineItem({ attachmentCount: 2 }), timelineItem({ id: "vi1", kind: "VISIT", title: "Revisión", status: "SCHEDULED", path: "/pets/visits/vi1" })]) });
    await renderWithApp(detail("health"), { fetch: server.fetch });
    const items = await screen.findAllByTestId("timeline-item");
    expect(within(items[0] as HTMLElement).getByRole("link").getAttribute("href")).toBe("/h/h1/pets/p1/vaccinations/va1");
    expect(items[0]?.textContent).toContain("2 ficheros");
    expect(items[1]?.textContent).toContain("Programada");
    await click("timeline-filter-VISIT");
    await click("timeline-filter-VACCINATION");
    await waitFor(() => expect(server.reads.some((read) => new URL(`http://x${read.slice(4)}`).searchParams.get("kinds") === "VACCINATION,VISIT")).toBe(true));
  });

  it("RF-MAS-33 y RF-MAS-34 (web): vencidas y obligatorias delante, con la nota de zona y el aviso fijo", async () => {
    const server = fakeServer({
      "GET /pets/settings": () => Response.json(settings({ regionNote: "Aquí se pide la A" })),
      "GET /pets/care-plans": () =>
        page([carePlan({ id: "c", name: "Pauta C", nextDueDate: daysFromToday(90), status: "OK" }), carePlan({ id: "b", name: "Pauta B", nextDueDate: daysFromToday(-9), status: "OVERDUE" }), carePlan({ id: "a", name: "Pauta A", nextDueDate: daysFromToday(-2), status: "OVERDUE", isRequired: true })]),
    });
    await renderWithApp(detail("health"), { fetch: server.fetch });
    await waitFor(() => expect(screen.getAllByTestId("care-plan").map((row) => row.dataset.plan)).toEqual(["a", "b", "c"]));
    expect(within(screen.getAllByTestId("care-plan")[0] as HTMLElement).getByTestId("required-badge").textContent).toBe("Obligatoria en tu zona");
    expect((await screen.findByTestId("region-note")).textContent).toBe("Aquí se pide la A");
    expect(screen.getByTestId("care-plans").textContent).toContain("Comprueba la normativa de tu comunidad o pregunta a tu veterinario");
  });

  it("RF-MAS-113 (web): totales, desglose por origen y registros con coste", async () => {
    const server = fakeServer({
      "GET /pets/pets/p1/costs": () => Response.json(petCosts({ totalCents: 9_000, yearToDateCents: 6_000, last12MonthsCents: 7_000, byOrigin: [{ origin: "VET", amountCents: 6_000 }, { origin: "ALLOCATED", amountCents: 3_000 }] })),
      "GET /costs": (url) => (url.searchParams.get("sourceModule") === "pets" ? page([visitCost()], { summary: { count: 1, totalCents: 6_000, linkableCount: 1 } }) : page([visitCost({ id: "x2", description: "Pienso", amountCents: 3_000, source: { moduleId: "expenses", entityType: "expense", entityId: "e1" } })], { summary: { count: 1, totalCents: 3_000, linkableCount: 0 } })),
    });
    await renderWithApp(detail("costs"), { fetch: server.fetch });
    expect((await screen.findByTestId("costs-yearToDate")).textContent).toContain("60,00");
    expect(screen.getByTestId("costs-total").textContent).toContain("90,00");
    expect(screen.getAllByTestId("costs-origin").map((row) => row.dataset.origin)).toEqual(["VET", "ALLOCATED"]);
    expect(within(await screen.findByTestId("pet-cost")).getByRole("link").getAttribute("href")).toBe("/h/h1/pets/go/vetVisit/vi1");
    expect((await screen.findByTestId("allocated-total")).textContent).toContain("30,00");
  });
});

describe("peso", () => {
  it("RF-MAS-06 (web): LIMITED apunta un peso con coma; la gráfica tiene su tabla con la variación", async () => {
    const server = fakeServer({ "GET /pets/weights": () => page([weight({ id: "w2", measuredOn: "2026-12-01", weightGrams: 7_550, changeGrams: 300 }), weight({ canDelete: false })]), "POST /pets/weights": () => created(weight()) });
    await renderWithApp(<WeightsPage household={limited()} petId="p1" />, { fetch: server.fetch });
    expect(await screen.findByTestId("weights-chart")).toBeTruthy();
    const rows = screen.getAllByTestId("weight-row");
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining("+0,3 kg"), expect.stringContaining("—")]);
    await save();
    expect(await formError()).toContain("peso");
    await fill(/^Peso \(kg\)/, "7,6");
    await save();
    await waitFor(() => expect(server.writes).toEqual([["POST /pets/weights", { petId: "p1", weightGrams: 7_600, measuredOn: TODAY }]]));
    await waitFor(async () => expect(await valueOf(/^Peso \(kg\)/)).toBe(""));
  });
});

describe("pautas, vacunas y desparasitaciones", () => {
  const plans = { "GET /pets/care-plans": () => page([carePlan({ nextDueDate: daysFromToday(5), status: "DUE_SOON" }), carePlan({ id: "cp2", kind: "DEWORMING_EXTERNAL", name: "Externa" })]) };

  it("RF-MAS-30 (web): una pauta propia enseña su próxima fecha antes de guardarla", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ "POST /pets/care-plans": () => created(carePlan()) });
    await renderWithApp(<CarePlanNewPage household={household()} {...record} onSaved={onSaved} />, { fetch: server.fetch });
    await screen.findByTestId("care-plan-form");
    expect(screen.getByTestId("next-due").textContent).toContain("Sin próxima fecha");
    await save();
    expect(await formError()).toContain("nombre");
    await fill("Nombre", "Vacuna A");
    await fill("Cada", "10");
    await fill("Periodo", "DAY");
    await fill("Última vez", TODAY);
    expect(screen.getByTestId("next-due").textContent).toMatch(/^Próxima: /);
    await userEvent.click(screen.getByRole("checkbox", { name: /Obligatoria en tu zona/ }));
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(server.writes[0]?.[1]).toMatchObject({ petId: "p1", kind: "VACCINATION", name: "Vacuna A", intervalValue: 10, intervalUnit: "DAY", baselineDoneOn: TODAY, isRequired: true, leadTimeDays: [14, 3] });
  });

  it("RF-MAS-30 (desactivar en la web): la pauta se pausa sin borrarla, y sus registros la cumplen desde aquí", async () => {
    const server = fakeServer({ "GET /pets/care-plans/cp1": () => Response.json(carePlan()), "PATCH /pets/care-plans/cp1": () => Response.json(carePlan({ isActive: false })) });
    await renderWithApp(<CarePlanPage household={household()} {...record} carePlanId="cp1" />, { fetch: server.fetch });
    expect((await screen.findByTestId("care-plan-record")).getAttribute("href")).toBe("/h/h1/pets/p1/vaccinations/new?plan=cp1");
    await click("care-plan-toggle");
    await waitFor(() => expect(server.writes).toEqual([["PATCH /pets/care-plans/cp1", { isActive: false }]]));
  });

  it("RF-MAS-20 y RF-MAS-31 (web): la vacuna propone su pauta y el veterinario habitual, y «válida hasta» fija la próxima", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ ...plans, ...withPet({ primaryVetContactId: "c1", primaryVetContact: contact() }), "GET /contacts": () => page([]), "POST /pets/vaccinations": () => created(vaccination()) });
    await renderWithApp(<VaccinationNewPage household={household()} {...record} onSaved={onSaved} />, { fetch: server.fetch });
    await screen.findByTestId("vaccination-form");
    expect(await valueOf("Vacuna")).toBe("Vacuna A");
    expect(await valueOf("Pauta que cumple")).toBe("cp1");
    const byInterval = screen.getByTestId("next-due").textContent;
    await fill(/Válida hasta/, daysFromToday(400));
    expect(screen.getByTestId("next-due").textContent).not.toBe(byInterval);
    await fill("Lote", "L-1");
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(server.writes[0]?.[1]).toEqual({ petId: "p1", name: "Vacuna A", administeredOn: TODAY, validUntilDate: daysFromToday(400), batchNumber: "L-1", contactId: "c1", carePlanId: "cp1" });
  });

  it("RF-MAS-21 (web): el tipo decide la pauta; apuntada desde una visita, lleva su día", async () => {
    const visit = { id: "vi1", petId: "p1", visitDate: "2026-11-10" };
    const server = fakeServer({ ...plans, "GET /pets/visits/vi1": async () => Response.json((await import("../testing/fixtures")).visit(visit)), "POST /pets/dewormings": () => created(deworming()) });
    await renderWithApp(<DewormingNewPage household={household()} {...record} visitId="vi1" />, { fetch: server.fetch });
    await screen.findByTestId("deworming-form");
    expect(screen.queryByTestId("next-due")).toBeNull();
    await fill("Tipo", "EXTERNAL");
    expect(await valueOf("Pauta que cumple")).toBe("cp2");
    await save();
    await waitFor(() => expect(server.writes).toEqual([["POST /pets/dewormings", { petId: "p1", type: "EXTERNAL", administeredOn: "2026-11-10", carePlanId: "cp2", visitId: "vi1" }]]));
  });

  it("borrar una vacuna avisa de que su pauta vuelve atrás", async () => {
    const onClose = vi.fn();
    const server = fakeServer({ "GET /pets/vaccinations/va1": () => Response.json(vaccination({ carePlanId: "cp1", carePlanName: "Vacuna A" })), "DELETE /pets/vaccinations/va1": () => Response.json({ ok: true }) });
    await renderWithApp(<VaccinationPage household={household()} {...record} onClose={onClose} vaccinationId="va1" />, { fetch: server.fetch });
    await click("record-remove");
    const dialog = (await screen.findByText(/volverá a la fecha/)).closest("dialog") as HTMLElement;
    fireEvent.click(within(dialog).getByRole("button", { name: "Borrar", hidden: true }));
    await waitFor(() => expect(server.writes.map(([key]) => key)).toEqual(["DELETE /pets/vaccinations/va1"]));
  });

  it("`?record=` abre la desparasitación cuando no es una vacuna, y dice que no existe cuando no es ninguna", async () => {
    const onFound = vi.fn();
    const server = fakeServer({ "GET /pets/dewormings/de1": () => Response.json(deworming()) });
    const view = await renderWithApp(<RecordRedirectPage household={household()} petId="p1" recordId="de1" onFound={onFound} />, { fetch: server.fetch });
    await waitFor(() => expect(onFound).toHaveBeenCalledWith("dewormings"));
    view.unmount();
    await renderWithApp(<RecordRedirectPage household={household()} petId="p1" recordId="zz" onFound={nothing} />, { fetch: server.fetch });
    expect(await screen.findByTestId("pets-missing")).toBeTruthy();
  });
});

describe("ajustes y direcciones", () => {
  it("los ajustes guardan unidad, nota y especies, sin tocar el conjunto de plantillas", async () => {
    const server = fakeServer({ "PATCH /pets/settings": (_url, body) => Response.json({ ...settings(), ...(body as object) }) });
    await renderWithApp(<PetsSettingsPage household={household()} />, { fetch: server.fetch });
    await fill("Unidad de peso", "lb");
    await fill("Nota sobre tu zona", " Una nota ");
    await userEvent.click(screen.getByRole("checkbox", { name: "Gato" }));
    await save();
    await screen.findByText("Guardado");
    expect(server.writes[0]?.[1]).toMatchObject({ weightUnit: "lb", regionNote: "Una nota", identificationRequiredSpecies: ["dog", "ferret"], defaultLeadTimeDays: [14, 3] });
    expect(server.writes[0]?.[1]).not.toHaveProperty("templateSet");
  });

  it("los parámetros que no valen se ignoran", () => {
    expect(parsePetSearch({ tab: "health", saved: "1", record: 3 })).toEqual({ tab: "health", saved: true });
    expect(parsePetSearch({ tab: "nada" })).toEqual({});
    expect(parseNewVisitSearch({ pet: "p1", done: true, date: "ayer" })).toEqual({ pet: "p1", done: true });
  });
});
