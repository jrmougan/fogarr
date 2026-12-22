import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Paper } from "@fogarr/module-vehicles/contract";
import type { Issue, TimelineItem } from "@fogarr/module-vehicles/domain/types";
import { renderWithApp } from "@/testing/render";
import { ConsumptionSection } from "../components/consumption-section";
import { consumptionRange } from "../components/consumption-period";
import { costRange } from "../components/cost-period";
import { CostsPanel } from "../components/costs-panel";
import { HistoryTab } from "../components/history-tab";
import { byYear, fillMonths } from "../components/month-chart";
import { PapersTab } from "../components/papers-tab";
import { conflict, consumption, costBreakdown, fakeServer, household, householdDetail, overview, page, settings, tco, TODAY, vehicle, without } from "../testing/fixtures";
import { VehiclesUpcomingWidget } from "../widgets/upcoming-widget";
import { GaragePage } from "./garage-page";
import { OdometerPage } from "./odometer-page";
import { parseOdometerSearch, parseVehicleSearch } from "./search";
import { ServicePlanNewPage } from "./service-plan-pages";
import { VehiclesSettingsPage } from "./settings-page";
import { VehicleDetailPage } from "./vehicle-detail-page";
import { VehicleEditPage, VehicleNewPage } from "./vehicle-form-pages";

// Segunda parte: coste total de propiedad, desglose, historial, papeles, plantillas, borrado y averías.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const nothing = () => undefined;
const V1 = "/vehicles/vehicles/v1";
const fill = async (label: string | RegExp, value: string) => fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const click = async (name: string | RegExp) => userEvent.click(await screen.findByRole("button", { name, hidden: true }));
beforeEach(() => window.localStorage.clear());

describe("costes", () => {
  const panel = (props: Partial<Parameters<typeof CostsPanel>[0]> = {}) => <CostsPanel household={household()} vehicle={vehicle()} period="year" onPeriod={nothing} {...props} />;

  it("RF-VEH-40 (web): total con la depreciación, por kilómetro y por mes; sus registros son los de «Desde la compra»", async () => {
    const bought = vehicle({ purchaseDate: "2024-01-10", purchasePriceCents: 1_500_000, estimatedValueCents: 1_000_000 });
    const server = fakeServer({
      [`GET ${V1}/tco`]: () => Response.json(tco({ from: "2024-01-10", purchasePriceCents: 1_500_000, currentValueCents: 1_000_000, depreciationBasis: "ESTIMATE", depreciationCents: 500_000, usageCents: 320_000, totalCents: 820_000, categories: [{ category: "FUEL", totalCents: 320_000, count: 9 }], distanceKm: 25_000, costMillisPerKm: 328, costCentsPerMonth: 23_000 })),
    });
    const onPeriod = vi.fn();
    await renderWithApp(panel({ vehicle: bought, onPeriod }), { fetch: server.fetch });
    expect((await screen.findByTestId("tco-total")).textContent).toContain("8200,00");
    const card = screen.getByTestId("vehicle-tco").textContent;
    for (const text of ["0,328", "230,00", "25.000", "Depreciación", "5000,00"]) expect(card, text).toContain(text);
    expect(screen.getByTestId("tco-usage").textContent).toContain("3200,00");
    expect(screen.getByText("Coste total de propiedad")).toBeTruthy();
    expect(screen.queryByTestId("tco-missing")).toBeNull();
    await userEvent.click(screen.getByTestId("tco-records"));
    expect(onPeriod).toHaveBeenCalledWith("owned");
    expect(costRange("owned", "2026-12-21", bought)).toEqual({ from: "2024-01-10", to: "2026-12-21" });
    expect(costRange("owned", "2026-12-21", { purchaseDate: "2024-01-10", disposalDate: "2026-05-01" })).toEqual({ from: "2024-01-10", to: "2026-05-01" });
  });

  it("RF-VEH-40 a (web): sin datos de compra son «Costes de uso» y dice qué falta", async () => {
    await renderWithApp(panel(), { fetch: fakeServer().fetch });
    expect((await screen.findByTestId("tco-missing")).textContent).toContain("El precio de compra");
    expect(screen.getByTestId("tco-missing").textContent).toContain("La fecha de compra");
    expect(screen.getByText("Costes de uso")).toBeTruthy();
    expect(screen.queryByText("Coste total de propiedad")).toBeNull();
  });

  it("RF-VEH-28 (web, coste total): las multas se pueden dejar fuera", async () => {
    const server = fakeServer({ [`GET ${V1}/tco`]: (url) => Response.json(tco(url.searchParams.get("includeFines") === "false" ? {} : { usageCents: 10_000, totalCents: 10_000, categories: [{ category: "FINE", totalCents: 10_000, count: 1 }] })) });
    await renderWithApp(panel(), { fetch: server.fetch });
    await userEvent.click(await screen.findByLabelText("Contar las multas"));
    await waitFor(() => expect(screen.getByTestId("tco-total").textContent).toMatch(/^0,00/));
    expect(server.reads.some((read) => read.startsWith(`GET ${V1}/tco`) && read.includes("includeFines=false"))).toBe(true);
    // La casilla sigue ahí para volver a contarlas.
    expect(screen.getByLabelText("Contar las multas")).toBeTruthy();
  });

  it("RF-VEH-41 (gráfica): barras por mes con su tabla, y por año si hay varios", async () => {
    const breakdown = costBreakdown({ from: null, to: "2026-02-28", totalCents: 6_000, categories: [{ category: "FUEL", totalCents: 6_000, count: 3 }] as never, months: [{ month: "2025-11", totalCents: 1_000 }, { month: "2026-02", totalCents: 5_000 }] });
    await renderWithApp(panel({ period: "all" }), { fetch: fakeServer({ [`GET ${V1}/costs`]: () => Response.json(breakdown) }).fetch });
    const chart = await screen.findByTestId("costs-months-chart");
    expect(chart.getAttribute("aria-label")).toContain("tabla");
    expect(Array.from(chart.querySelectorAll("[data-bar]"), (bar) => bar.getAttribute("data-bar"))).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(chart.querySelector("[style]")).toBeNull();
    expect(within(screen.getByTestId("costs-months")).getAllByRole("rowheader", { hidden: true }).map((row) => row.textContent)).toEqual(["febrero de 2026", "noviembre de 2025"]);
    await userEvent.selectOptions(screen.getByLabelText("Agrupar por"), "Año");
    expect(within(screen.getByTestId("costs-months")).getAllByRole("rowheader", { hidden: true }).map((row) => row.textContent)).toEqual(["2026", "2025"]);
  });

  it("RF-VEH-41 b (meses): los vacíos valen cero y la gráfica no pasa de hoy", () => {
    const months = [{ key: "2026-02", cents: 5 }];
    expect(fillMonths(months, "2026-01-01", "2026-12-31", "2026-03-10").map(({ key, cents }) => [key, cents])).toEqual([["2026-01", 0], ["2026-02", 5], ["2026-03", 0]]);
    expect(fillMonths([], "2026-01-01", null, "2026-03-10")).toEqual([]);
    expect(byYear(fillMonths(months, "2025-12-01", null, "2026-03-10"))).toEqual([{ key: "2025", cents: 0 }, { key: "2026", cents: 5 }]);
  });

  it("RF-VEH-43 (web): dos descargas del mismo origen, solo con permiso", async () => {
    const first = await renderWithApp(panel(), { fetch: fakeServer().fetch });
    expect((await screen.findByTestId("csv-costs")).getAttribute("href")).toBe("/api/v1/households/h1/vehicles/vehicles/v1/export.csv?kind=costs");
    expect(screen.getByTestId("csv-refuels").getAttribute("href")).toContain("kind=refuels");
    expect(screen.getByTestId("csv-refuels").hasAttribute("download")).toBe(true);
    first.unmount();
    await renderWithApp(panel({ household: without("vehicles.data.export") }), { fetch: fakeServer().fetch });
    await screen.findByTestId("tco-total");
    expect(screen.queryByTestId("csv-costs")).toBeNull();
  });
});

describe("consumo e historial", () => {
  it("RF-VEH-11 a (web): tres meses, doce, el año natural y todo; sin datos lo explica y deja cambiar", async () => {
    expect(consumptionRange("quarter", "2026-12-21")).toEqual({ from: "2026-09-22", to: "2026-12-21" });
    expect(consumptionRange("year", "2026-12-21")).toEqual({ from: "2025-12-22", to: "2026-12-21" });
    expect(consumptionRange("thisYear", "2026-12-21")).toEqual({ from: "2026-01-01", to: "2026-12-21" });
    expect(consumptionRange("all", "2026-12-21")).toEqual({});
    const server = fakeServer({ [`GET ${V1}/consumption`]: () => Response.json(consumption()) });
    await renderWithApp(<ConsumptionSection household={household()} vehicleId="v1" />, { fetch: server.fetch });
    expect(await screen.findByTestId("consumption-empty")).toBeTruthy();
    expect(server.reads.some((read) => read.includes("consumption") && read.includes(`to=${TODAY}`))).toBe(true);
    await userEvent.selectOptions(screen.getByLabelText("Periodo"), "Todo");
    await waitFor(() => expect(server.reads).toContain(`GET ${V1}/consumption`));
  });

  it("Apartado 6 (historial): una sola lista, con filtro por tipo y «Ver más»", async () => {
    const item = (overrides: Partial<TimelineItem>): TimelineItem => ({ kind: "REFUEL", id: "r1", date: "2026-11-20", title: "38,4 L", subtitle: null, amountCents: 5_603, odometerKm: 61_200, path: "/vehicles/v1/refuels/r1", ...overrides });
    const server = fakeServer({
      [`GET ${V1}/timeline`]: (url) =>
        url.searchParams.get("kind") === "FINE" ? page([]) : url.searchParams.get("cursor") ? page([item({ kind: "ISSUE", id: "a1", title: "Ruido", amountCents: null, path: "/vehicles/v1/issues/a1" })]) : page([item({})], { nextCursor: "c1" }),
    });
    await renderWithApp(<HistoryTab household={household()} vehicle={vehicle()} />, { fetch: server.fetch });
    const row = await screen.findByTestId("timeline-item");
    await waitFor(() => expect(row.textContent).toContain("56,03"));
    expect(row.textContent).toContain("Repostaje o recarga");
    expect(within(row).getByRole("link", { hidden: true }).getAttribute("href")).toBe("/h/h1/vehicles/v1/refuels/r1");
    await click("Ver más");
    await waitFor(() => expect(screen.getAllByTestId("timeline-item").map((entry) => entry.getAttribute("data-kind"))).toEqual(["REFUEL", "ISSUE"]));
    await userEvent.selectOptions(screen.getByLabelText("Qué se ve"), "Multa");
    expect((await screen.findByTestId("timeline-empty")).textContent).toContain("de este tipo");
    expect(parseVehicleSearch({ tab: "history" })).toEqual({ tab: "history" });
  });
});

describe("papeles", () => {
  const paper = (overrides: Partial<Paper>): Paper => ({ moduleId: "vehicles", entityType: "refuel", entityId: "r1", title: "Repostaje", date: "2026-11-20", path: "/vehicles/v1/refuels/r1", attachments: [], ...overrides });
  const papers = { pinned: [paper({ moduleId: "core", entityType: "document", entityId: "d1", title: "Permiso de circulación", date: null, path: "/documents?open=d1" }), paper({ entityType: "insurancePolicy", entityId: "k1", title: "Seguros Mar", path: "/vehicles/v1/insurance/k1" })], documents: [], records: [paper({}), paper({ entityType: "serviceRecord", entityId: "s1", title: "Aceite" }), paper({ entityId: "r2", title: "Otro repostaje" })] };

  it("RF-VEH-31 (web): lo fijado arriba, con la póliza vigente, y los ficheros por origen", async () => {
    await renderWithApp(<PapersTab householdId="h1" vehicle={vehicle()} />, { fetch: fakeServer({ [`GET ${V1}/papers`]: () => Response.json(papers) }).fetch });
    const pinned = await screen.findByTestId("papers-pinned");
    expect(within(pinned).getAllByRole("link", { hidden: true }).map((link) => link.getAttribute("href"))).toEqual(["/h/h1/documents?open=d1", "/h/h1/vehicles/v1/insurance/k1"]);
    expect(within(screen.getByTestId("papers-refuel")).getAllByTestId("paper")).toHaveLength(2);
    expect(within(screen.getByTestId("papers-serviceRecord")).getAllByTestId("paper")).toHaveLength(1);
    expect(screen.getByTestId("obligations-section")).toBeTruthy();
  });

  it("RF-VEH-31 (permisos) (web): sin poder leer documentos, no se piden y quedan los papeles de los registros", async () => {
    const home = without("core.document.read");
    const server = fakeServer({ "GET ": () => Response.json(householdDetail(home)), [`GET ${V1}/papers`]: () => Response.json({ ...papers, pinned: [] }) });
    await renderWithApp(<VehicleDetailPage household={home} vehicleId="v1" tab="papers" onTab={nothing} onRemoved={nothing} />, { fetch: server.fetch });
    expect(await screen.findByTestId("papers-refuel")).toBeTruthy();
    expect(server.reads.some((read) => read.startsWith("GET /documents"))).toBe(false);
  });
});

describe("plantillas", () => {
  it("RF-VEH-15 (alta) (web): se eligen, se cambia el intervalo y viajan con el vehículo", async () => {
    const server = fakeServer({ "POST /vehicles/vehicles": () => Response.json({ ...vehicle(), warnings: [] }, { status: 201 }) });
    const onSaved = vi.fn();
    await renderWithApp(<VehicleNewPage household={household()} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await fill("Nombre", "León");
    const oil = (await screen.findAllByTestId("template-choice")).find((choice) => choice.getAttribute("data-template") === "engineOil") as HTMLElement;
    await userEvent.click(within(oil).getByRole("checkbox", { hidden: true }));
    await click("Crear");
    expect((await screen.findByTestId("vehicles-form-error")).textContent).toContain("Escribe los kilómetros actuales");
    fireEvent.change(within(oil).getByLabelText("Cada cuántos kilómetros"), { target: { value: "10.000" } });
    await fill("Kilómetros actuales", "61200");
    await click("Crear");
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("v1"));
    expect(server.writes[0]?.[1]).toMatchObject({ currentOdometerKm: 61_200, plans: [{ title: expect.any(String) as string, intervalKm: 10_000, intervalMonths: 12 }] });
  });

  it("RF-VEH-15 (plan nuevo) (web): una habitual rellena el formulario y se puede cambiar; un eléctrico no ofrece aceite", async () => {
    const server = fakeServer({ [`POST ${V1}/service-plans`]: () => Response.json({ id: "p9" }, { status: 201 }) });
    const first = await renderWithApp(<ServicePlanNewPage household={household()} vehicleId="v1" onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await userEvent.selectOptions(await screen.findByLabelText("Empezar por uno habitual"), "engineOil");
    expect((screen.getByLabelText("Cada cuántos meses") as HTMLInputElement).value).toBe("12");
    await fill("Cada cuántos meses", "6");
    await click("Guardar");
    await waitFor(() => expect(server.writes[0]?.[1]).toMatchObject({ intervalMonths: 6, title: expect.any(String) as string }));
    first.unmount();
    await renderWithApp(<ServicePlanNewPage household={household()} vehicleId="v1" onSaved={nothing} onCancel={nothing} />, { fetch: fakeServer({ [`GET ${V1}`]: () => Response.json(vehicle({ fuelType: "ELECTRIC" })) }).fetch });
    const options = Array.from((await screen.findByLabelText<HTMLSelectElement>("Empezar por uno habitual")).options, (option) => option.value);
    for (const key of ["engineOil", "sparkPlugs", "timingBelt"]) expect(options).not.toContain(key);
  });
});

describe("borrado definitivo", () => {
  const edit = (home = household(), onRemoved = nothing) => <VehicleEditPage household={home} vehicleId="v1" onDone={nothing} onRemoved={onRemoved} />;

  it("RF-VEH-05 (web): hay que escribir el nombre; con Gastos, los suyos se conservan salvo que se marque", async () => {
    const home = household({ modules: ["vehicles", "expenses"] });
    const server = fakeServer({ [`DELETE ${V1}`]: () => Response.json({ id: "v1", deleted: true }) });
    const onRemoved = vi.fn();
    const view = await renderWithApp(edit(home, onRemoved), { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("vehicle-remove"));
    const dialog = screen.getAllByRole("dialog", { hidden: true }).find((item) => item.textContent?.includes("para siempre")) as HTMLElement;
    const confirm = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Borrar para siempre", hidden: true });
    expect(confirm.disabled).toBe(true);
    const expenses = within(dialog).getByLabelText<HTMLInputElement>(/^Borrar también sus gastos/);
    expect(expenses.checked).toBe(false);
    expect(dialog.textContent).toContain("sus gastos se quedan en Gastos y los saldos no cambian. Si la marcas, se borran y cambian los saldos entre miembros");
    expect(dialog.textContent).toContain("imputado a mano no se borran");
    fireEvent.change(within(dialog).getByLabelText(/^Escribe «León»/), { target: { value: "leon" } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText(/^Escribe «León»/), { target: { value: " León " } });
    // Cancelar olvida la casilla: al volver a abrir sale otra vez sin marcar.
    await userEvent.click(expenses);
    expect(expenses.checked).toBe(true);
    expect(dialog.textContent).toContain("cambian los saldos entre miembros. Los ya liquidados se conservan");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancelar", hidden: true }));
    await userEvent.click(screen.getByTestId("vehicle-remove"));
    const send = async (mark: boolean) => {
      const again = screen.getAllByRole("dialog", { hidden: true }).find((item) => item.textContent?.includes("para siempre")) as HTMLElement;
      const box = within(again).getByLabelText<HTMLInputElement>(/^Borrar también sus gastos/);
      expect(box.checked).toBe(false);
      if (mark) await userEvent.click(box);
      fireEvent.change(within(again).getByLabelText(/^Escribe «León»/), { target: { value: "León" } });
      await userEvent.click(within(again).getByRole("button", { name: "Borrar para siempre", hidden: true }));
    };
    await send(false);
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(server.writes).toEqual([[`DELETE ${V1}`, { confirmName: "León", deleteExpenses: false }]]);
    view.unmount();

    const marked = fakeServer({ [`DELETE ${V1}`]: () => Response.json({ id: "v1", deleted: true }) });
    await renderWithApp(edit(home, onRemoved), { fetch: marked.fetch });
    await userEvent.click(await screen.findByTestId("vehicle-remove"));
    await send(true);
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(2));
    expect(marked.writes).toEqual([[`DELETE ${V1}`, { confirmName: "León", deleteExpenses: true }]]);
  });

  it("RF-VEH-05 (web, quién): solo con `canRemove`; también un vehículo archivado, y el error se lee", async () => {
    const papers = await renderWithApp(edit(household({ modules: ["vehicles", "expenses"] })), { fetch: fakeServer({ [`GET ${V1}`]: () => Response.json(vehicle({ expenseDocumentCount: 3 })) }).fetch });
    await userEvent.click(await screen.findByTestId("vehicle-remove"));
    // Los documentos de sus gastos solo se van si se borran los gastos (RF-GAS-05 CA7).
    expect(screen.queryByTestId("expense-documents-warning")).toBeNull();
    await userEvent.click(await screen.findByLabelText(/Borrar también sus gastos/));
    expect(screen.getByTestId("expense-documents-warning").textContent).toContain("3 documentos");
    papers.unmount();
    const cannot = await renderWithApp(edit(), { fetch: fakeServer({ [`GET ${V1}`]: () => Response.json(vehicle({ canRemove: false })) }).fetch });
    await screen.findByTestId("vehicle-form");
    expect(screen.queryByTestId("vehicle-remove")).toBeNull();
    cannot.unmount();
    const archived = fakeServer({ [`GET ${V1}`]: () => Response.json(vehicle({ archivedAt: "2026-12-01T10:00:00.000Z" })), [`DELETE ${V1}`]: () => conflict("CONFIRM_NAME_MISMATCH", undefined, 422) });
    await renderWithApp(<VehicleDetailPage household={household()} vehicleId="v1" tab="summary" onTab={nothing} onRemoved={nothing} />, { fetch: archived.fetch });
    await userEvent.click(await screen.findByTestId("vehicle-remove"));
    // Sin Gastos no se habla de gastos.
    expect(screen.queryByLabelText(/^Borrar también sus gastos/)).toBeNull();
    await fill(/^Escribe «León»/, "León");
    await userEvent.click(within(screen.getByRole("dialog", { hidden: true })).getByRole("button", { name: "Borrar para siempre", hidden: true }));
    expect(await within(screen.getByRole("dialog", { hidden: true })).findByRole("alert", { hidden: true })).toBeTruthy();
    expect(archived.writes[0]?.[1]).toEqual({ confirmName: "León" });
  });
});

describe("averías, lectura y ajustes", () => {
  const issue = { id: "a1", vehicleId: "v1", vehicleName: "León", title: "Pierde aceite", severity: "HIGH" as const, status: "OPEN" as const, path: "/vehicles/v1/issues/a1" };

  it("RF-VEH-18 b y RF-VEH-37 (web): las averías abiertas salen en el garaje, la ficha y el widget", async () => {
    const replies = {
      "GET /vehicles/overview": () => Response.json(overview({ openIssues: [issue] })),
      "GET /vehicles/vehicles": () => page([vehicle({ openIssueCount: 1 })]),
      [`GET ${V1}`]: () => Response.json(vehicle({ openIssueCount: 1, openIssues: [{ ...issue, occurredDate: "2026-12-01", odometerKm: null, resolvedDate: null } as unknown as Issue] })),
    };
    const garage = await renderWithApp(<GaragePage household={household()} search={{ garage: true }} onView={nothing} onOnly={nothing} />, { fetch: fakeServer(replies).fetch });
    expect((await screen.findByTestId("open-issues-badge")).textContent).toBe("1 avería abierta");
    const row = await screen.findByTestId("garage-issues");
    expect(row.textContent).toContain("Pierde aceite · León");
    expect(within(row).getByRole("link", { hidden: true }).getAttribute("href")).toBe("/h/h1/vehicles/v1/issues/a1");
    garage.unmount();
    const detail = await renderWithApp(<VehicleDetailPage household={household()} vehicleId="v1" tab="summary" onTab={nothing} onRemoved={nothing} />, { fetch: fakeServer(replies).fetch });
    expect((await screen.findByTestId("issue-section")).textContent).toContain("Pierde aceite");
    expect(screen.getByTestId("open-issues-badge")).toBeTruthy();
    detail.unmount();
    await renderWithApp(<VehiclesUpcomingWidget householdId="h1" widgetId="vehicles.upcoming" title="Vehículos" />, { fetch: fakeServer(replies).fetch });
    expect((await screen.findByTestId("widget-vehicles-issues")).textContent).toContain("Pierde aceite · León");
  });

  it("RF-VEH-07c b (web, la pantalla): con `?new=1` el formulario de lectura va lo primero y con el foco", async () => {
    expect(parseOdometerSearch({ new: "1" })).toEqual({ new: true });
    expect(parseOdometerSearch({ new: "x" })).toEqual({});
    await renderWithApp(<OdometerPage household={household()} vehicleId="v1" adding />, { fetch: fakeServer().fetch });
    const form = await screen.findByTestId("reading-form");
    expect(document.activeElement).toBe(within(form).getByLabelText("Kilómetros"));
    expect(form.compareDocumentPosition(screen.getByTestId("odometer-current")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("RF-VEH-07c, RF-VEH-25 y RF-VEH-28 (ajustes) (web): días sin lectura, avisos y gasto por defecto", async () => {
    const server = fakeServer({ "PUT /vehicles/settings": (_url, body) => Response.json({ ...settings(), ...(body as object) }) });
    await renderWithApp(<VehiclesSettingsPage household={household()} />, { fetch: server.fetch });
    expect(await screen.findByText(/^Avisos: Impuesto/)).toBeTruthy();
    expect(screen.getByText("Avisos: multas")).toBeTruthy();
    await fill("Días sin lectura de kilómetros para pedir una", "400");
    await click("Guardar");
    expect((await screen.findByRole("alert")).textContent).toContain("0 a 365");
    await fill("Días sin lectura de kilómetros para pedir una", "0");
    await userEvent.click(screen.getByLabelText("Multas"));
    await click("Guardar");
    await waitFor(() => expect(server.writes[0]?.[1]).toMatchObject({ odometerNudgeDays: 0, createExpenseByDefault: { fine: true, taxPayment: true, otherCost: true } }));
  });
});
