import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { renderWithApp } from "@/testing/render";
import { costRange } from "../components/cost-period";
import { CostsTab } from "../components/costs-tab";
import { MaintenanceTab } from "../components/maintenance-tab";
import { PapersTab } from "../components/papers-tab";
import { nextPeriod } from "../components/policy-draft";
import { planProgress } from "../components/plan-draft";
import { contact, costBreakdown, daysFromToday, fakeServer, household, householdDetail, inspection, inspectionDetail, page, policy, policyDetail, servicePlan, serviceRecord, serviceRecordDetail, settings, TODAY, vehicle, without } from "../testing/fixtures";
import { VehicleCostsPage } from "./costs-page";
import { InspectionNewPage, InspectionPage, InspectionsPage } from "./inspection-pages";
import { InsurancePage, PolicyNewPage, PolicyPage, PolicyRenewPage } from "./insurance-pages";
import { ServicePlanEditPage, ServicePlanNewPage, ServicePlansPage } from "./service-plan-pages";
import { ServiceRecordNewPage, ServiceRecordPage, ServiceRecordsPage } from "./service-record-pages";
import { parseCostsSearch, parsePlanSearch, parseRecordSearch } from "./service-search";

// Planes, intervenciones, inspecciones, seguros, costes y papeles, con los hooks y los textos de verdad.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const V = "/vehicles/vehicles/v1";
const nothing = () => undefined;
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const fill = async (label: string | RegExp, value: string) => fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const save = async () => userEvent.click(await button("Guardar"));
const created = (body: unknown) => Response.json(body, { status: 201 });
/** Lo que puede LIMITED: ver y registrar repostajes. */
const LIMITED = without("vehicles.record.create", "vehicles.record.update", "vehicles.record.delete", "vehicles.vehicle.update");
const cost = (overrides: Record<string, unknown> = {}) => ({ id: "x1", moduleId: "vehicles", entityType: "serviceRecord", entityId: "s1", amountCents: 12_000, currency: "EUR", date: "2026-11-10", paidByMemberId: "m1", status: "UNLINKED", link: null, ...overrides }) as never;
beforeEach(() => window.localStorage.clear());

describe("planes de mantenimiento", () => {
  const plans = () =>
    page([
      servicePlan({ id: "p2", title: "Filtros", status: "OVERDUE", remainingKm: -300, nextDueDate: daysFromToday(-4), effectiveDueDate: daysFromToday(-4), lastDoneDate: daysFromToday(-369) }),
      servicePlan({ needsReadings: true, remainingKm: null }),
      servicePlan({ id: "p3", title: "Correa", isActive: false }),
    ]);

  it("RF-VEH-14 (web): cada plan enseña lo gastado en kilómetros y en tiempo, también con palabras", async () => {
    await renderWithApp(<ServicePlansPage household={household()} vehicleId="v1" />, { fetch: fakeServer({ [`GET ${V}/service-plans`]: plans }).fetch });
    const active = within(await screen.findByTestId("plans-active")).getAllByTestId("plan-item");
    expect(active.map((row) => row.getAttribute("data-plan"))).toEqual(["Filtros", "Cambio de aceite"]);
    const [overdue, noReadings] = active as [HTMLElement, HTMLElement];
    expect(within(overdue).getByTestId("plan-bar-km").textContent).toContain("300 km de más");
    expect(within(overdue).getByTestId("plan-bar-time").textContent).toContain("4 días de más");
    expect(overdue.textContent).toContain("Vencid");
    // Sin lecturas no hay barra de kilómetros y se dice por qué.
    expect(within(noReadings).queryByTestId("plan-bar-km")).toBeNull();
    expect(within(noReadings).getByTestId("plan-needs-readings").textContent).toContain("Añade lecturas");
    const paused = within(screen.getByTestId("plans-paused")).getByTestId("plan-item");
    expect(paused.getAttribute("data-status")).toBe("PAUSED");
    expect(within(paused).queryByRole("progressbar")).toBeNull();
  });

  it("RF-VEH-14 (cálculo de las barras): sin intervalo no hay barra, y pasarse no baja de cero", () => {
    const base = { intervalKm: null, remainingKm: null, lastDoneDate: "2026-01-01", nextDueDate: "2026-12-31" };
    expect(planProgress(base, "2026-12-21")).toEqual({ km: null, time: { total: 364, left: 10, used: 354 } });
    expect(planProgress({ ...base, intervalKm: 10_000, remainingKm: 10_500, nextDueDate: null }, "2026-12-21")).toEqual({ km: { total: 10_000, left: 10_500, used: 0 }, time: null });
  });

  it("RF-VEH-14 (web): `?plan=` resalta el del aviso y le da el foco; si ya no existe, lo dice", async () => {
    const server = fakeServer({ [`GET ${V}/service-plans`]: plans });
    const { unmount } = await renderWithApp(<ServicePlansPage household={household()} vehicleId="v1" planId="p1" />, { fetch: server.fetch });
    await waitFor(() => expect(document.activeElement?.getAttribute("data-plan")).toBe("Cambio de aceite"));
    expect(document.activeElement?.getAttribute("aria-current")).toBe("true");
    unmount();
    await renderWithApp(<ServicePlansPage household={household()} vehicleId="v1" planId="gone" />, { fetch: server.fetch });
    expect((await screen.findByTestId("plan-missing")).textContent).toContain("ya no existe");
  });

  it("RF-VEH-13 (web): un plan pide algún intervalo y se crea sin punto de partida", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ [`POST ${V}/service-plans`]: () => created(servicePlan()) });
    await renderWithApp(<ServicePlanNewPage household={household()} vehicleId="v1" onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await fill("Qué hay que hacer", "Cambio de aceite");
    await save();
    expect((await screen.findByTestId("vehicles-form-error")).textContent).toContain("cada cuántos meses");
    expect(server.writes).toEqual([]);
    await fill(/^Cada cuántos kilómetros/, "15.000");
    await fill("Cada cuántos meses", "12");
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("p1"));
    expect(server.writes).toEqual([[`POST ${V}/service-plans`, { title: "Cambio de aceite", intervalKm: 15_000, intervalMonths: 12, notes: null }]]);
  });

  it("RF-VEH-13 (web): editar manda solo lo que cambia, y el punto de partida de una intervención no se toca aquí", async () => {
    const server = fakeServer({ [`GET ${V}/service-plans`]: () => page([servicePlan({ lastServiceRecordId: "s1" })]), [`PATCH ${V}/service-plans/p1`]: () => Response.json(servicePlan()) });
    await renderWithApp(<ServicePlanEditPage household={household()} vehicleId="v1" planId="p1" onSaved={nothing} onRemoved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await userEvent.click(await screen.findByLabelText(/^En marcha/));
    expect(screen.queryByLabelText("Fecha de la última vez")).toBeNull();
    await save();
    await waitFor(() => expect(server.writes).toEqual([[`PATCH ${V}/service-plans/p1`, { isActive: false }]]));
  });

  it("RF-VEH-13 y RF-VEH-14 (web): quien solo lee, o con el vehículo archivado, no ve «Hecho» ni «Añadir»", async () => {
    const server = fakeServer({ [`GET ${V}/service-plans`]: plans });
    const { unmount } = await renderWithApp(<ServicePlansPage household={LIMITED} vehicleId="v1" />, { fetch: server.fetch });
    await screen.findByTestId("plans-active");
    for (const id of ["plan-new", "plan-done", "plan-edit"]) expect(screen.queryByTestId(id)).toBeNull();
    unmount();
    const archived = fakeServer({ [`GET ${V}/service-plans`]: plans, [`GET ${V}`]: () => Response.json(vehicle({ archivedAt: "2026-12-01T00:00:00.000Z" })) });
    await renderWithApp(<ServicePlansPage household={household()} vehicleId="v1" />, { fetch: archived.fetch });
    await screen.findByTestId("plans-active");
    for (const id of ["plan-new", "plan-done", "plan-edit"]) expect(screen.queryByTestId(id)).toBeNull();
  });
});

describe("intervenciones", () => {
  const plans = () => page([servicePlan({ status: "DUE_SOON" }), servicePlan({ id: "p2", title: "Filtros", status: "OK" }), servicePlan({ id: "p3", title: "Bujías", status: "OVERDUE" })]);

  it("RF-VEH-17 (web): «Hecho» abre la intervención con ese plan marcado, y guardar lo cumple", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ [`GET ${V}/service-plans`]: plans, [`POST ${V}/service-records`]: () => created(serviceRecordDetail()) });
    await renderWithApp(<ServiceRecordNewPage household={household()} vehicleId="v1" planId="p1" onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    const boxes = within(await screen.findByTestId("service-record-plans"));
    expect((boxes.getByLabelText(/^Cambio de aceite/) as HTMLInputElement).checked).toBe(true);
    expect((boxes.getByLabelText(/^Filtros/) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText("Qué se ha hecho") as HTMLInputElement).value).toContain("Cambio de aceite");
    expect(screen.getByTestId("service-record-needs-km")).toBeTruthy();
    await fill(/^Kilómetros/, "61.300");
    expect(screen.queryByTestId("service-record-needs-km")).toBeNull();
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("s1"));
    expect(server.writes[0]?.[1]).toMatchObject({ serviceDate: TODAY, odometerKm: 61_300 });
    expect(server.writes[0]?.[1]).toHaveProperty("servicePlanIds", expect.arrayContaining(["p1"]));
    expect(server.writes[0]?.[1]).not.toHaveProperty("cost");
  });

  it("RF-VEH-39 (web): con importe ofrece «Añadir a Gastos», marcada según los ajustes del módulo", async () => {
    const replies = { "GET ": () => Response.json(householdDetail(household(), { expenses: true })), [`POST ${V}/service-records`]: () => created(serviceRecordDetail()) };
    const server = fakeServer(replies);
    const { unmount } = await renderWithApp(<ServiceRecordNewPage household={household()} vehicleId="v1" onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await fill("Qué se ha hecho", "Pastillas");
    expect(screen.queryByTestId("cost-field")).toBeNull();
    await fill(/^Importe/, "120");
    await waitFor(() => expect((screen.getByTestId("cost-add-to-expenses") as HTMLInputElement).checked).toBe(true));
    await save();
    await waitFor(() => expect(server.writes[0]?.[1]).toMatchObject({ amountCents: 12_000, cost: { paidByMemberId: "m1", createExpense: true } }));
    unmount();
    const off = fakeServer({ ...replies, "GET /vehicles/settings": () => Response.json(settings({ createExpenseByDefault: { ...settings().createExpenseByDefault, serviceRecord: false } })) });
    await renderWithApp(<ServiceRecordNewPage household={household()} vehicleId="v1" onSaved={nothing} onCancel={nothing} />, { fetch: off.fetch });
    await fill(/^Importe/, "120");
    await waitFor(() => expect((screen.getByTestId("cost-add-to-expenses") as HTMLInputElement).checked).toBe(false));
  });

  it("RF-VEH-16 (web): la lista dice qué falta por completar; quien solo lee no registra", async () => {
    const server = fakeServer({ [`GET ${V}/service-records`]: () => page([serviceRecord({ needsReview: true }), serviceRecord({ id: "s2", title: "Frenos", amountCents: 9_950, workshopContact: contact(), invoiceAttachmentIds: ["a1"] })]) });
    await renderWithApp(<ServiceRecordsPage household={LIMITED} vehicleId="v1" />, { fetch: server.fetch });
    const [first, second] = (await screen.findAllByTestId("service-record-item")) as [HTMLElement, HTMLElement];
    expect(within(first).getByTestId("needs-review").textContent).toBe("Pendiente de completar");
    expect(second.textContent).toContain("Talleres Ruiz");
    expect(second.textContent).toContain("1 fichero");
    await waitFor(() => expect(second.textContent).toContain("99,50"));
    expect(screen.queryByTestId("service-record-new")).toBeNull();
  });

  it("RF-VEH-16 y RF-VEH-18 (dato de garantía) (web): la ficha enseña el taller con su teléfono, los planes y la garantía", async () => {
    const record = serviceRecordDetail({ workshopContactId: "c1", workshopContact: contact(), warrantyUntilDate: "2027-11-10", warrantyUntilKm: 80_000, plans: [{ id: "p1", title: "Cambio de aceite" }], cost: cost({ amountCents: 12_000 }), canUpdate: false, canDelete: false });
    await renderWithApp(<ServiceRecordPage household={household()} vehicleId="v1" serviceRecordId="s1" editing={false} onEditing={nothing} onRemoved={nothing} />, { fetch: fakeServer({ [`GET ${V}/service-records/s1`]: () => Response.json(record) }).fetch });
    const phone = await screen.findByRole("link", { name: /600 111 222/ });
    expect(phone.getAttribute("href")).toMatch(/^tel:/);
    expect(within(screen.getByTestId("service-record-fulfilled")).getByRole("link").getAttribute("href")).toBe("/h/h1/vehicles/v1/service-plans?plan=p1");
    expect(screen.getByTestId("service-record-page").textContent).toContain("80.000 km");
    expect((await screen.findByTestId("cost-badge")).textContent).toContain("120,00");
    // El servidor dice que no es suya: ni editar ni borrar.
    expect(screen.queryByTestId("service-record-edit")).toBeNull();
    expect(screen.queryByTestId("record-remove")).toBeNull();
  });

  it("RF-VEH-16 (web): el salto de kilómetros del alta se ve en la ficha, y se olvida al salir", async () => {
    const record = serviceRecordDetail({ odometerKm: 99_000 });
    const server = fakeServer({ [`POST ${V}/service-records`]: () => created({ ...record, warnings: ["ODOMETER_JUMP"] }), [`GET ${V}/service-records/s1`]: () => Response.json(record) });
    const form = await renderWithApp(<ServiceRecordNewPage household={household()} vehicleId="v1" onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await fill("Qué se ha hecho", "Revisión");
    await save();
    await waitFor(() => expect(server.writes).toHaveLength(1));
    form.unmount();
    const detail = <ServiceRecordPage household={household()} vehicleId="v1" serviceRecordId="s1" editing={false} onEditing={nothing} onRemoved={nothing} />;
    const view = await renderWithApp(detail, { fetch: server.fetch });
    expect((await screen.findByTestId("saved-warning")).getAttribute("data-warning")).toBe("ODOMETER_JUMP");
    view.unmount();
    await renderWithApp(detail, { fetch: server.fetch });
    await screen.findByTestId("service-record-edit");
    expect(screen.queryByTestId("saved-warning")).toBeNull();
  });
});

describe("inspecciones", () => {
  it("RF-VEH-20 y RF-VEH-21 (web): la lista enseña la próxima fecha y si es una propuesta", async () => {
    const server = fakeServer({ [`GET ${V}`]: () => Response.json(vehicle({ suggestedInspectionDate: "2028-05-04" })) });
    await renderWithApp(<InspectionsPage household={household()} vehicleId="v1" />, { fetch: server.fetch });
    expect((await screen.findByTestId("inspection-next")).textContent).toContain("Orientativa");
    expect(screen.getByTestId("inspections-empty")).toBeTruthy();
    expect((await screen.findByTestId("inspection-new")).textContent).toBe("Registrar ITV");
  });

  it("RF-VEH-21 (web): una favorable propone hasta cuándo vale y manda lo que se ve", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ [`GET ${V}`]: () => Response.json(vehicle({ firstRegistrationDate: "2015-05-04" })), [`POST ${V}/inspections`]: () => created(inspectionDetail()) });
    await renderWithApp(<InspectionNewPage household={household()} vehicleId="v1" onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    // Un turismo de más de diez años pasa la ITV cada año.
    await waitFor(() => expect((screen.getByLabelText(/^Válida hasta/) as HTMLInputElement).value).toBe(addToPlainDate(TODAY, { years: 1 })));
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("i1"));
    expect(server.writes[0]?.[1]).toMatchObject({ inspectionDate: TODAY, result: "FAVORABLE", validUntilDate: addToPlainDate(TODAY, { years: 1 }) });
  });

  it("RF-VEH-22 (web): una desfavorable pide cuándo repetirla; una negativa avisa de que no puede circular", async () => {
    const server = fakeServer({ [`POST ${V}/inspections`]: () => created(inspectionDetail({ result: "NEGATIVE" })) });
    await renderWithApp(<InspectionNewPage household={household()} vehicleId="v1" onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await userEvent.selectOptions(await screen.findByLabelText("Resultado"), "Desfavorable");
    const recheck = (screen.getByLabelText(/^Fecha límite para repetirla/) as HTMLInputElement).value;
    expect(recheck > TODAY).toBe(true);
    expect(screen.queryByLabelText(/^Válida hasta/)).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText("Resultado"), "Negativa");
    expect(screen.getByTestId("inspection-form").textContent).toContain("no puede circular");
    await save();
    await waitFor(() => expect(server.writes[0]?.[1]).toMatchObject({ result: "NEGATIVE", recheckByDate: recheck }));
    expect(JSON.stringify(server.writes[0]?.[1])).not.toMatch(/"validUntilDate":"/);
  });

  it("RF-VEH-22 (web): el aviso sigue en la lista y en la ficha mientras no se supere", async () => {
    const pending = inspection({ result: "UNFAVORABLE", validUntilDate: null, recheckByDate: daysFromToday(30), isPendingRecheck: true });
    const server = fakeServer({ [`GET ${V}`]: () => Response.json(vehicle({ pendingRecheck: pending })), [`GET ${V}/inspections`]: () => page([pending]), [`GET ${V}/inspections/i1`]: () => Response.json(inspectionDetail(pending)) });
    const { unmount } = await renderWithApp(<InspectionsPage household={household()} vehicleId="v1" />, { fetch: server.fetch });
    expect((await screen.findByTestId("inspection-recheck")).textContent).toContain("Falta superar la inspección");
    unmount();
    await renderWithApp(<InspectionPage household={household()} vehicleId="v1" inspectionId="i1" editing={false} onEditing={nothing} onRemoved={nothing} />, { fetch: server.fetch });
    expect(await screen.findByTestId("inspection-recheck")).toBeTruthy();
    expect(screen.getByTestId("inspection-result").textContent).toBe("Desfavorable");
  });
});

describe("seguro", () => {
  it("RF-VEH-23 (web): la aseguradora es obligatoria y el periodo propuesto es de un año", async () => {
    const server = fakeServer();
    await renderWithApp(<PolicyNewPage household={household()} vehicleId="v1" onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    expect(((await screen.findByLabelText(/^Termina el/)) as HTMLInputElement).value).toBe(addToPlainDate(addToPlainDate(TODAY, { years: 1 }), { days: -1 }));
    await fill("Empieza el", "2026-03-01");
    expect((screen.getByLabelText(/^Termina el/) as HTMLInputElement).value).toBe("2027-02-28");
    await save();
    expect((await screen.findByTestId("vehicles-form-error")).textContent).toContain("Elige la aseguradora");
    expect(server.writes).toEqual([]);
  });

  it("RF-VEH-23 (web): los teléfonos de siniestros y de asistencia se marcan con un toque", async () => {
    const detail = policyDetail({ insurerContact: contact({ id: "c2", name: "Seguros Mar", phone: "900 100 200", emergencyPhone: "900 911 911" }) });
    const server = fakeServer({ [`GET ${V}/insurance-policies/k1`]: () => Response.json(detail), [`GET ${V}/insurance-policies`]: () => page([detail]) });
    await renderWithApp(<PolicyPage household={household()} vehicleId="v1" policyId="k1" editing={false} onEditing={nothing} onRemoved={nothing} />, { fetch: server.fetch });
    expect((await screen.findByTestId("policy-state")).textContent).toBe("Vigente");
    const calls = screen.getAllByRole("link").map((link) => link.getAttribute("href")).filter((href) => href?.startsWith("tel:"));
    expect(calls).toContain("tel:900100200");
    expect(calls).toContain("tel:900911911");
  });

  it("RF-VEH-24 (web): renovar copia todo menos la prima, enlaza el periodo siguiente y avisa del solape", async () => {
    const start = daysFromToday(-365);
    const old = policyDetail({ startDate: start, endDate: addToPlainDate(TODAY, { days: -1 }), excessCents: 30_000 });
    const renewed = policyDetail({ id: "k2", previousPolicyId: "k1", startDate: TODAY, amountCents: 35_000, amountDeltaCents: 3_000 });
    const onSaved = vi.fn();
    const server = fakeServer({
      [`GET ${V}/insurance-policies/k1`]: () => Response.json(old),
      [`GET ${V}/insurance-policies/k2`]: () => Response.json(renewed),
      [`POST ${V}/insurance-policies/k1/renew`]: () => created({ ...renewed, warnings: ["POLICY_OVERLAP"] }),
    });
    const form = await renderWithApp(<PolicyRenewPage household={household()} vehicleId="v1" policyId="k1" onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    const premium = (await screen.findByLabelText(/^Prima/)) as HTMLInputElement;
    expect(premium.value).toBe("");
    expect((screen.getByLabelText("Empieza el") as HTMLInputElement).value).toBe(TODAY);
    fireEvent.change(premium, { target: { value: "350" } });
    await waitFor(() => expect(screen.getByTestId("policy-form").textContent).toContain("30,00"));
    expect(screen.getByTestId("policy-form").textContent).toContain("más que el periodo anterior");
    await userEvent.click(await button("Renovar"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("k2"));
    expect(server.writes[0]?.[1]).toMatchObject({ insurerContactId: "c2", policyNumber: "P-123", excessCents: 30_000, startDate: TODAY, amountCents: 35_000 });
    form.unmount();
    await renderWithApp(<PolicyPage household={household()} vehicleId="v1" policyId="k2" editing={false} onEditing={nothing} onRemoved={nothing} />, { fetch: server.fetch });
    expect((await screen.findByTestId("saved-warning")).getAttribute("data-warning")).toBe("POLICY_OVERLAP");
  });

  it("RF-VEH-24 a (periodo): el siguiente empieza al día siguiente y dura lo mismo", () => {
    expect(nextPeriod({ startDate: "2025-03-01", endDate: "2026-02-28" })).toEqual({ startDate: "2026-03-01", endDate: "2027-02-28" });
    expect(nextPeriod({ startDate: "2026-01-15", endDate: "2026-07-14" })).toEqual({ startDate: "2026-07-15", endDate: "2027-01-14" });
    expect(nextPeriod({ startDate: "2026-01-01", endDate: "2026-01-10" })).toEqual({ startDate: "2026-01-11", endDate: "2026-01-20" });
  });

  it("RF-VEH-24 y RF-VEH-39 (web): la que empieza más adelante se guarda sin gasto y lo dice; una ya renovada no se renueva otra vez", async () => {
    const current = policyDetail();
    const server = fakeServer({
      "GET ": () => Response.json(householdDetail(household(), { expenses: true })),
      [`GET ${V}/insurance-policies/k1`]: () => Response.json(current),
      [`GET ${V}/insurance-policies`]: () => page([policy({ id: "k2", previousPolicyId: "k1" }), current]),
      [`POST ${V}/insurance-policies/k1/renew`]: () => created(policyDetail({ id: "k2" })),
    });
    const { unmount } = await renderWithApp(<PolicyRenewPage household={household()} vehicleId="v1" policyId="k1" onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await fill(/^Prima/, "350");
    expect(await screen.findByTestId("policy-deferred")).toBeTruthy();
    await userEvent.click(await button("Renovar"));
    await waitFor(() => expect(server.writes[0]?.[1]).toMatchObject({ cost: { createExpense: false } }));
    unmount();
    await renderWithApp(<PolicyPage household={household()} vehicleId="v1" policyId="k1" editing={false} onEditing={nothing} onRemoved={nothing} />, { fetch: server.fetch });
    expect((await screen.findByTestId("policy-renewed")).getAttribute("href")).toBe("/h/h1/vehicles/v1/insurance/k2");
    expect(screen.queryByTestId("policy-renew")).toBeNull();
  });

  it("RF-VEH-23 (web): sin la sección de seguro no se ofrece añadir pólizas", async () => {
    await renderWithApp(<InsurancePage household={household()} vehicleId="v1" />, { fetch: fakeServer({ [`GET ${V}`]: () => Response.json(vehicle({ hasInsurance: false })) }).fetch });
    await screen.findByTestId("insurance-empty");
    expect(screen.queryByTestId("policy-new")).toBeNull();
  });
});

describe("costes, papeles y pestaña de mantenimiento", () => {
  const breakdown = () =>
    Response.json(
      costBreakdown({
        totalCents: 17_603,
        categories: [
          { category: "SERVICE", totalCents: 12_000, count: 1 },
          { category: "FUEL", totalCents: 5_603, count: 1 },
        ],
        months: [{ month: "2026-11", totalCents: 17_603 }],
        entries: [
          { entityType: "refuel", entityId: "r1", category: "FUEL", title: "Repostaje", date: "2026-11-20", amountCents: 5_603, path: "/vehicles/v1/refuels/r1" },
          { entityType: "serviceRecord", entityId: "s1", category: "SERVICE", title: "Cambio de aceite", date: "2026-11-10", amountCents: 12_000, path: "/vehicles/v1/service-records/s1" },
        ] as never,
      }),
    );

  it("RF-VEH-41 (web): total, categorías que llevan a sus registros y meses; el periodo se cambia", async () => {
    const server = fakeServer({ [`GET ${V}/costs`]: breakdown });
    await renderWithApp(<CostsTab householdId="h1" vehicle={vehicle()} />, { fetch: server.fetch });
    expect((await screen.findByTestId("costs-total")).textContent).toContain("176,03");
    const service = screen.getAllByTestId("costs-category")[0] as HTMLElement;
    expect(service.textContent).toContain("Mantenimiento");
    expect(within(service).getByRole("link", { hidden: true }).getAttribute("href")).toBe("/h/h1/vehicles/v1/service-records/s1");
    expect(screen.getByTestId("costs-months").textContent).toContain("noviembre de 2026");
    await userEvent.selectOptions(screen.getByLabelText("Periodo"), "Todo");
    await waitFor(() => expect(server.reads.some((read) => read.startsWith(`GET ${V}/costs?`) && read.includes("all=true"))).toBe(true));
  });

  it("RF-VEH-41 b (periodos): doce meses por defecto, y los años naturales enteros", async () => {
    expect(costRange("year", "2026-12-21")).toEqual({});
    expect(costRange("lastYear", "2026-12-21")).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    const onPeriod = vi.fn();
    await renderWithApp(<VehicleCostsPage household={household()} vehicleId="v1" period="year" onPeriod={onPeriod} />, { fetch: fakeServer().fetch });
    expect(await screen.findByTestId("costs-empty")).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText("Periodo"), "El año pasado");
    expect(onPeriod).toHaveBeenCalledWith("lastYear");
  });

  it("RF-VEH-30 (documentos) (web): los papeles listan los documentos del vehículo y llevan a la ITV y al seguro", async () => {
    const server = fakeServer();
    await renderWithApp(<PapersTab householdId="h1" vehicle={vehicle({ nextInspectionDate: "2027-05-04", currentPolicies: [policy()] })} />, { fetch: server.fetch });
    expect((await screen.findByTestId("papers-inspections")).getAttribute("href")).toBe("/h/h1/vehicles/v1/inspections");
    expect(screen.getByTestId("papers-tab").textContent).toContain("Seguros Mar");
    await waitFor(() => expect(server.reads.some((read) => read.startsWith("GET /documents?") && read.includes("v1"))).toBe(true));
  });

  it("RF-VEH-14 y RF-VEH-16 (web): la pestaña enseña los planes en marcha y las cinco últimas intervenciones", async () => {
    const records = Array.from({ length: 7 }, (_, index) => serviceRecord({ id: `s${index}`, title: `Trabajo ${index}` }));
    const server = fakeServer({ [`GET ${V}/service-plans`]: () => page([servicePlan(), servicePlan({ id: "p3", title: "Correa", isActive: false })]), [`GET ${V}/service-records`]: () => page(records) });
    await renderWithApp(<MaintenanceTab householdId="h1" vehicle={vehicle()} />, { fetch: server.fetch });
    expect((await screen.findAllByTestId("plan-item")).map((row) => row.getAttribute("data-plan"))).toEqual(["Cambio de aceite"]);
    expect(await screen.findAllByTestId("service-record-item")).toHaveLength(5);
    expect(screen.getByTestId("plan-done").getAttribute("href")).toBe("/h/h1/vehicles/v1/service-records/new?plan=p1");
    expect(screen.getByTestId("service-records-all")).toBeTruthy();
  });

  it("RF-VEH-14 (enlaces): lo que no vale en la URL se ignora", () => {
    expect(parsePlanSearch({ plan: "p1" })).toEqual({ plan: "p1" });
    expect(parsePlanSearch({ plan: 3 })).toEqual({});
    expect(parseRecordSearch({ edit: 1 })).toEqual({ edit: true });
    expect(parseRecordSearch({ edit: "no" })).toEqual({});
    expect(parseCostsSearch({ period: "all" })).toEqual({ period: "all" });
    expect(parseCostsSearch({ period: "siglo" })).toEqual({});
  });
});
