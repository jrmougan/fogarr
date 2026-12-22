import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cost } from "@fogarr/core/contract";
import { renderWithApp } from "@/testing/render";
import { conflict, consumption, contact, due, fakeServer, household, householdDetail, overview, page, policy, reading, refuel, refuelDetail, settings, TODAY, vehicle, without } from "../testing/fixtures";
import { VehiclesUpcomingWidget } from "../widgets/upcoming-widget";
import { EntityRedirectPage } from "./entity-redirect-page";
import { GaragePage } from "./garage-page";
import { OdometerPage } from "./odometer-page";
import { RefuelDetailPage, RefuelNewPage } from "./refuel-form-pages";
import { RefuelListPage } from "./refuel-list-page";
import { VehiclesSettingsPage } from "./settings-page";
import { VehicleDetailPage } from "./vehicle-detail-page";
import { VehicleEditPage, VehicleNewPage } from "./vehicle-form-pages";

// Garaje, ficha, repostajes, cuentakilómetros y ajustes, con los componentes, los hooks y los textos de verdad.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const nothing = () => undefined;
const button = (name: string | RegExp) => screen.findByRole("button", { name, hidden: true });
const fill = async (label: string | RegExp, value: string) => fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const V1 = "/vehicles/vehicles/v1";
const van = vehicle({ id: "v2", name: "Furgo", type: "VAN", fuelType: "DIESEL", isMine: true, plate: "9876XYZ", currentOdometerKm: 120_000 });
const plugin = vehicle({ fuelType: "PLUGIN_HYBRID_GASOLINE", homeElectricityPriceMillis: 150 });
const cost = (overrides: Partial<Cost> = {}): Cost => ({
  id: "k1", source: { moduleId: "vehicles", entityType: "refuel", entityId: "r1" }, subject: { moduleId: "vehicles", entityType: "vehicle", entityId: "v1" },
  amountCents: 5_603, currency: "EUR", date: "2026-11-20", description: "Repostaje", paidByMemberId: "m1", status: "UNLINKED", link: null, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", ...overrides,
}) as unknown as Cost;
beforeEach(() => window.localStorage.clear());

describe("garaje", () => {
  it("RF-VEH-03 c (web): con un solo vehículo abre su ficha; al volver al garaje, se queda", async () => {
    const onOnly = vi.fn();
    const server = fakeServer();
    const first = await renderWithApp(<GaragePage household={household()} search={{}} onView={nothing} onOnly={onOnly} />, { fetch: server.fetch });
    await waitFor(() => expect(onOnly).toHaveBeenCalledWith("v1"));
    first.unmount();
    onOnly.mockClear();
    await renderWithApp(<GaragePage household={household()} search={{ garage: true }} onView={nothing} onOnly={onOnly} />, { fetch: server.fetch });
    expect((await screen.findByTestId("vehicle-card")).textContent).toContain("1234BCD");
    expect(screen.getByTestId("vehicle-add").getAttribute("href")).toBe("/h/h1/vehicles/new");
    expect(onOnly).not.toHaveBeenCalled();
  });

  it("RF-VEH-03 a y b (web): el orden del servidor, el estado con texto y los filtros", async () => {
    const onView = vi.fn();
    const server = fakeServer({
      "GET /vehicles/vehicles": () => page([vehicle({ overdueCount: 2, dueSoonCount: 1 }), van]),
      "GET /vehicles/overview": () => Response.json(overview({ vehicleCount: 2, upcoming: [due({ status: "OVERDUE", dueDate: "2026-01-10" })] })),
    });
    const first = await renderWithApp(<GaragePage household={household()} search={{}} onView={onView} onOnly={nothing} />, { fetch: server.fetch });
    const cards = await screen.findAllByTestId("vehicle-card");
    expect(cards.map((card) => card.dataset["vehicle"])).toEqual(["León", "Furgo"]);
    expect(cards[0]?.textContent).toContain("Vencidos: 2");
    expect(cards[0]?.textContent).toContain("Próximo");
    expect((await screen.findByTestId("garage-upcoming")).textContent).toContain("ITV · León");
    expect(screen.getByTestId("due-row").textContent).toContain("Venció el");
    await userEvent.click(await button("Archivados"));
    expect(onView).toHaveBeenCalledWith("archived");
    first.unmount();
    await renderWithApp(<GaragePage household={household()} search={{ view: "mine" }} onView={onView} onOnly={nothing} />, { fetch: server.fetch });
    await waitFor(() => expect(server.reads.some((read) => read.startsWith("GET /vehicles/vehicles?") && read.includes("mine=true"))).toBe(true));
  });

  it("RF-VEH-37 (web): el widget enseña hasta cinco vencimientos y «Repostaje»; sin vehículos, invita a crear el primero", async () => {
    const many = Array.from({ length: 7 }, (_, index) => due({ id: `d${index}` }));
    const full = fakeServer({ "GET /vehicles/overview": () => Response.json(overview({ upcoming: many, suggestedVehicleId: "v2" })) });
    const widget = <VehiclesUpcomingWidget householdId="h1" widgetId="vehicles.upcoming" title="Próximos vencimientos" />;
    const first = await renderWithApp(widget, { fetch: full.fetch });
    expect(within(await screen.findByTestId("widget-vehicles-upcoming")).getAllByTestId("due-row")).toHaveLength(5);
    expect(screen.getByTestId("widget-refuel").getAttribute("href")).toBe("/h/h1/vehicles/v2/refuels/new");
    first.unmount();
    const empty = fakeServer({ "GET /vehicles/overview": () => Response.json(overview({ vehicleCount: 0, suggestedVehicleId: null })) });
    await renderWithApp(widget, { fetch: empty.fetch });
    await screen.findByTestId("widget-vehicles-empty");
    expect(screen.getByRole("link", { name: "Añadir vehículo" })).toBeTruthy();
  });
});

describe("alta y edición", () => {
  it("RF-VEH-01 a y RF-VEH-02 (web): con tipo y nombre se crea; una bicicleta, sin combustible", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ "POST /vehicles/vehicles": () => Response.json({ ...vehicle(), warnings: [] }, { status: 201 }) });
    await renderWithApp(<VehicleNewPage household={household()} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await userEvent.click(await button("Crear"));
    expect((await screen.findByRole("alert")).textContent).toBe("Ponle un nombre");
    await userEvent.click(screen.getByRole("radio", { name: "Bicicleta" }));
    await fill("Nombre", "La bici");
    await userEvent.click(await button("Crear"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("v1"));
    expect(server.writes).toEqual([["POST /vehicles/vehicles", { type: "BICYCLE", name: "La bici", fuelType: "NONE", ownershipKind: "OWNED" }]]);
  });

  it("RF-VEH-01 c, RF-VEH-20 a y RF-VEH-26 (web): propone ITV y distintivo sin aplicarlos solos; la matrícula repetida se explica", async () => {
    const server = fakeServer({ "POST /vehicles/vehicles": () => conflict("VEHICLE_PLATE_TAKEN") });
    await renderWithApp(<VehicleNewPage household={household()} onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await fill("Nombre", "León");
    await fill("Matrícula", "AA-123-ZZ");
    expect(await screen.findByText(/no tiene la forma habitual/)).toBeTruthy();
    await fill("Primera matriculación", "2025-05-10");
    const suggestion = within(await screen.findByTestId("suggest-inspection"));
    expect(screen.getByTestId("suggest-label").textContent).toContain("C");
    expect((screen.getByLabelText("Próxima fecha: ITV") as HTMLInputElement).value).toBe("");
    await userEvent.click(suggestion.getByRole("button", { name: "Usar", hidden: true }));
    await userEvent.click(await button("Crear"));
    await screen.findByRole("alert");
    expect(server.writes[0]?.[1]).toMatchObject({ plate: "AA123ZZ", nextInspectionDate: "2029-05-10" });
    expect(server.writes[0]?.[1]).not.toHaveProperty("environmentalLabel");
  });

  it("RF-VEH-26 b (web): con otro país no hay distintivo ni sugerencia", async () => {
    const server = fakeServer({ "GET /vehicles/settings": () => Response.json(settings({ countryProfile: "GENERIC" })) });
    await renderWithApp(<VehicleNewPage household={household()} onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await fill("Primera matriculación", "2023-05-10");
    expect(await screen.findByLabelText("Próxima fecha: Inspección")).toBeTruthy();
    expect(screen.queryByLabelText("Distintivo ambiental")).toBeNull();
    expect(screen.queryByTestId("suggest-inspection")).toBeNull();
  });

  it("RF-VEH-02 b y RF-VEH-32 (web): activa una sección y guarda los conductores aparte", async () => {
    const onDone = vi.fn();
    const server = fakeServer({ [`GET ${V1}`]: () => Response.json(vehicle({ hasInsurance: false })), [`PATCH ${V1}`]: () => Response.json({ ...vehicle(), warnings: [] }), [`PUT ${V1}/drivers`]: () => Response.json(vehicle()) });
    await renderWithApp(<VehicleEditPage household={household()} vehicleId="v1" onDone={onDone} onRemoved={nothing} />, { fetch: server.fetch });
    const drivers = within(await screen.findByTestId("vehicle-drivers"));
    fireEvent.click(await drivers.findByLabelText("Ana"));
    fireEvent.click(drivers.getByLabelText("Bea"));
    fireEvent.change(drivers.getByLabelText("Conductor principal"), { target: { value: "m2" } });
    await userEvent.click(screen.getByTestId("drivers-save"));
    await waitFor(() => expect(server.writes[0]).toEqual([`PUT ${V1}/drivers`, { drivers: [{ memberId: "m1", isPrimary: false }, { memberId: "m2", isPrimary: true }] }]));
    fireEvent.click(screen.getByLabelText("Seguro"));
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(server.writes[1]).toEqual([`PATCH ${V1}`, { hasInsurance: true }]);
  });

  it("RF-VEH-04 (web): archivar envía motivo, fecha, precio y kilómetros; archivado, solo se consulta y se recupera", async () => {
    const server = fakeServer({ [`POST ${V1}/archive`]: () => Response.json(vehicle()), [`POST ${V1}/restore`]: () => Response.json(vehicle()) });
    const first = await renderWithApp(<VehicleEditPage household={household()} vehicleId="v1" onDone={nothing} onRemoved={nothing} />, { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("vehicle-archive"));
    await fill(/Precio de venta/, "9500");
    await fill("Kilómetros finales", "62.000");
    await userEvent.click((await screen.findAllByRole("button", { name: "Archivar", hidden: true })).at(-1) as HTMLElement);
    await waitFor(() => expect(server.writes[0]).toEqual([`POST ${V1}/archive`, { reason: "SOLD", disposalDate: TODAY, salePriceCents: 950_000, finalOdometerKm: 62_000 }]));
    first.unmount();
    const archived = fakeServer({ [`GET ${V1}`]: () => Response.json(vehicle({ archivedAt: "2026-12-01T10:00:00.000Z", archiveReason: "SOLD" })), [`POST ${V1}/restore`]: () => Response.json(vehicle()) });
    await renderWithApp(<VehicleDetailPage household={household()} vehicleId="v1" tab="summary" onTab={nothing} onRemoved={nothing} />, { fetch: archived.fetch });
    await userEvent.click(await screen.findByTestId("vehicle-restore"));
    for (const id of ["vehicle-refuel", "vehicle-edit", "vehicle-update-km", "inspection-confirm"]) expect(screen.queryByTestId(id), id).toBeNull();
    await waitFor(() => expect(archived.writes.map(([key]) => key)).toEqual([`POST ${V1}/restore`]));
  });
});

describe("ficha", () => {
  const detail = (home = household()) => <VehicleDetailPage household={home} vehicleId="v1" tab="summary" onTab={nothing} onRemoved={nothing} />;

  it("RF-VEH-20 a y b (web): la fecha sugerida se confirma o se corrige; hasta entonces no se guarda", async () => {
    const server = fakeServer({ [`GET ${V1}`]: () => Response.json(vehicle({ suggestedInspectionDate: "2027-05-10" })), [`PATCH ${V1}`]: () => Response.json({ ...vehicle(), warnings: [] }) });
    await renderWithApp(detail(), { fetch: server.fetch });
    expect((await screen.findByTestId("inspection-suggestion")).textContent).toContain("orientativa");
    expect(server.writes).toEqual([]);
    await userEvent.click(await button("Confirmar la fecha"));
    await waitFor(() => expect(server.writes).toEqual([[`PATCH ${V1}`, { nextInspectionDate: "2027-05-10" }]]));
  });

  it("RF-VEH-02 a (web): una bicicleta no enseña repostajes, kilómetros ni ITV", async () => {
    const bike = vehicle({ type: "BICYCLE", fuelType: "NONE", tracksOdometer: false, tracksEnergy: false, hasInspection: false, hasInsurance: false });
    const server = fakeServer({ [`GET ${V1}`]: () => Response.json(bike) });
    await renderWithApp(detail(), { fetch: server.fetch });
    await screen.findByTestId("vehicle-header");
    for (const id of ["vehicle-refuel", "vehicle-refuels", "vehicle-km", "vehicle-odometer", "inspection-suggestion"]) expect(screen.queryByTestId(id), id).toBeNull();
  });

  it("RF-VEH-07b, RF-VEH-32 y apartado 6 (web): resumen con vencimientos, póliza con teléfono, uso, consumo y conductores", async () => {
    const assistance = contact({ id: "c3", name: "Asistencia Mar", phone: null, emergencyPhone: "900 555 555" });
    const server = fakeServer({
      [`GET ${V1}`]: () =>
        Response.json(
          vehicle({
            nextInspectionDate: "2027-01-10",
            upcoming: [due({ title: "Cambio de aceite", isEstimated: true, remainingKm: 1_200, dueOdometerKm: 75_000 })],
            currentPolicies: [policy({ assistanceContact: assistance })],
            usage: { annualKm: 12_000, source: "READINGS" },
            averageConsumption: [{ energyKind: "GASOLINE", averageMilliPer100Km: 6_400 }],
            drivers: [{ memberId: "m1", isPrimary: true }, { memberId: "m2", isPrimary: false }],
          }),
        ),
    });
    await renderWithApp(detail(), { fetch: server.fetch });
    expect((await screen.findByTestId("vehicle-upcoming")).textContent).toMatch(/Hacia el .*según el uso · faltan 1\.200 km · a los 75\.000 km/);
    expect(within(screen.getByTestId("vehicle-policy")).getAllByTestId("contact-call").map((node) => node.getAttribute("href"))).toEqual(["tel:900100200", "tel:900555555"]);
    expect(await screen.findByText("6,4 L/100 km")).toBeTruthy();
    expect(screen.getByText("Unos 12.000 km al año, según las lecturas")).toBeTruthy();
    expect(await screen.findByText("Ana (principal), Bea")).toBeTruthy();
  });

  it("RF-NUC-174 (web): el resumen lista los gastos imputados al vehículo con su total", async () => {
    const cost = { id: "c1", source: { moduleId: "expenses", entityType: "expense", entityId: "e1" }, subject: { moduleId: "vehicles", entityType: "vehicle", entityId: "v1" }, amountCents: 3_450, currency: "EUR", date: "2026-11-20", description: "Alfombrillas", categoryHint: null, paidByMemberId: "m2", status: "LINKED", link: null, createdAt: "", updatedAt: "" };
    const server = fakeServer({ "GET /costs": () => Response.json({ items: [cost], nextCursor: null, summary: { count: 1, totalCents: 3_450, linkableCount: 0 } }) });
    await renderWithApp(detail(), { fetch: server.fetch });
    expect((await screen.findByTestId("allocated-cost")).textContent).toContain("Alfombrillas");
    expect(screen.getByTestId("allocated-total").textContent).toContain("34,50");
    const read = server.reads.find((item) => item.startsWith("GET /costs?"));
    for (const part of ["subjectType=vehicle", "subjectId=v1", "sourceModule=expenses"]) expect(read).toContain(part);
  });

  it("RF-VEH-08 (permisos, web): quien solo consulta no ve acciones", async () => {
    const server = fakeServer();
    await renderWithApp(detail(without("vehicles.log.create", "vehicles.vehicle.update")), { fetch: server.fetch });
    await screen.findByTestId("vehicle-header");
    for (const id of ["vehicle-refuel", "vehicle-edit", "vehicle-update-km", "inspection-confirm"]) expect(screen.queryByTestId(id), id).toBeNull();
  });
});

describe("repostajes", () => {
  const written = { ...refuel(), warnings: [], expenseNotCreated: null };
  const newPage = (props: Partial<Parameters<typeof RefuelNewPage>[0]> = {}) => <RefuelNewPage household={household()} vehicleId="v1" onVehicle={nothing} onSaved={nothing} onCancel={nothing} {...props} />;

  it("RF-VEH-08 a, d y e (web): foco en kilómetros, calcula el precio y un reintento envía el mismo id", async () => {
    const onSaved = vi.fn();
    let attempts = 0;
    const server = fakeServer({ [`POST ${V1}/refuels`]: () => (++attempts === 1 ? conflict("INTERNAL_SERVER_ERROR", undefined, 500) : Response.json({ ...written, warnings: ["ODOMETER_JUMP"] }, { status: 201 })) });
    await renderWithApp(newPage({ onSaved }), { fetch: server.fetch });
    const odometer = await screen.findByLabelText("Kilómetros");
    expect(document.activeElement).toBe(odometer);
    expect(screen.getByText(/Última lectura: 61\.200 km/)).toBeTruthy();
    await userEvent.type(odometer, "61800");
    await userEvent.type(screen.getByLabelText("Cantidad (L)"), "38,4");
    await userEvent.type(await screen.findByLabelText("Importe total (EUR)"), "56,03");
    expect(screen.getByText(/Calculado: 1,459/)).toBeTruthy();
    expect((screen.getByLabelText("Cantidad (L)") as HTMLInputElement).inputMode).toBe("decimal");
    await userEvent.click(await button("Guardar"));
    await screen.findByRole("alert");
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("v1", { saved: "r1", jump: true }));
    const [first, second] = server.writes.map(([, body]) => body);
    expect(first).toMatchObject({ id: expect.any(String) as string, refuelDate: TODAY, energyKind: "GASOLINE", quantityMilli: 38_400, amountCents: 5_603, unitPriceMillis: 1_459, odometerKm: 61_800, isFullTank: true, cost: { paidByMemberId: "m1", createExpense: false } });
    expect(second).toEqual(first);
  });

  it("RF-VEH-07 a (web): si los kilómetros no encajan, dice con qué lectura", async () => {
    const server = fakeServer({ [`POST ${V1}/refuels`]: () => conflict("ODOMETER_INCONSISTENT", { readingDate: "2026-03-12", odometerKm: 61_200, relation: "EARLIER" }, 422) });
    await renderWithApp(newPage(), { fetch: server.fetch });
    await fill("Cantidad (L)", "10");
    await fill("Kilómetros", "60000");
    await userEvent.click(await button("Guardar"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/12 mar 2026 ya marcaba 61\.200 km/);
  });

  it("RF-VEH-08 a (web): si los tres valores no cuadran avisa y no envía", async () => {
    const server = fakeServer();
    await renderWithApp(newPage(), { fetch: server.fetch });
    await fill("Cantidad (L)", "40");
    await fill(/Precio por L/, "1,459");
    await fill(/Importe total/, "50");
    expect((await screen.findByRole("alert")).textContent).toContain("no da ese importe");
    await userEvent.click(await button("Guardar"));
    expect(server.writes).toEqual([]);
  });

  it("RF-VEH-08 d y RF-VEH-33 (web): se elige vehículo de un toque, primero los propios, y se conserva lo tecleado", async () => {
    const onVehicle = vi.fn();
    const server = fakeServer({ "GET /vehicles/vehicles": () => page([vehicle(), van]) });
    await renderWithApp(newPage({ onVehicle }), { fetch: server.fetch });
    const choice = within(await screen.findByTestId("refuel-vehicle"));
    expect(choice.getAllByRole("radio").map((node) => node.closest("label")?.textContent)).toEqual(["Furgo", "León"]);
    expect((choice.getByLabelText("León") as HTMLInputElement).checked).toBe(true);
    await userEvent.click(choice.getByLabelText("Furgo"));
    expect(onVehicle).toHaveBeenCalledWith("v2");
  });

  it("RF-VEH-39 y RF-VEH-12 b (web): «Añadir a Gastos» marcada según los ajustes; en casa, desmarcada y con la tarifa", async () => {
    const server = fakeServer({ "GET ": () => Response.json(householdDetail(household(), { expenses: true })), "GET /vehicles/vehicles": () => page([plugin]), [`POST ${V1}/refuels`]: () => Response.json(written, { status: 201 }) });
    await renderWithApp(newPage(), { fetch: server.fetch });
    await fill("Cantidad (L)", "20");
    await fill(/Importe total/, "30");
    expect(((await screen.findByTestId("cost-add-to-expenses")) as HTMLInputElement).checked).toBe(true);
    await userEvent.selectOptions(screen.getByLabelText("Energía"), "Electricidad");
    await fill(/Importe total/, "");
    expect(await screen.findByText(/Con tu tarifa de casa: 3,00/)).toBeTruthy();
    expect((screen.getByTestId("cost-add-to-expenses") as HTMLInputElement).checked).toBe(false);
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(server.writes[0]?.[1]).toMatchObject({ energyKind: "ELECTRICITY", chargeKind: "HOME", amountCents: 300, cost: { createExpense: false } }));
  });

  it("RF-VEH-10 y flujo A (web): tras guardar enseña el consumo del tramo y por qué no hay gasto", async () => {
    const server = fakeServer({
      [`GET ${V1}/refuels`]: () => page([refuel()]),
      [`GET ${V1}/refuels/r1`]: () => Response.json(refuelDetail({ cost: cost() })),
      [`GET ${V1}/consumption`]: () =>
        Response.json(
          consumption({
            energies: [
              { energyKind: "GASOLINE", averageMilliPer100Km: 6_200, lastMilliPer100Km: 6_400, bestMilliPer100Km: 6_000, worstMilliPer100Km: 6_400, costCentsPer100Km: 934, totalQuantityMilli: 74_400, totalAmountCents: 10_800, averageUnitPriceMillis: 1_452,
                segments: [{ refuelId: "r0", date: "2026-10-20", distanceKm: 600, quantityMilli: 36_000, consumptionMilliPer100Km: 6_000, costCentsPer100Km: 870 }, { refuelId: "r1", date: "2026-11-20", distanceKm: 600, quantityMilli: 38_400, consumptionMilliPer100Km: 6_400, costCentsPer100Km: 934 }] },
            ],
          }),
        ),
    });
    await renderWithApp(<RefuelListPage household={household()} vehicleId="v1" search={{ saved: "r1", reason: "POLICY" }} />, { fetch: server.fetch });
    expect((await screen.findByTestId("refuel-saved")).textContent).toContain("6,4 L/100 km");
    expect(screen.getByTestId("cost-amount").textContent).toContain("56,03");
    expect(screen.getByRole("alert").textContent).toContain("El hogar no admite gastos");
    const block = within(await screen.findByTestId("consumption-GASOLINE"));
    expect(block.getByTestId("consumption-chart-GASOLINE").getAttribute("aria-label")).toBe("Consumo de cada tramo (Gasolina)");
    expect(block.getAllByRole("row", { hidden: true })).toHaveLength(3);
    expect(screen.getByTestId("refuel-row").textContent).toContain("38,4 L");
  });

  it("RF-VEH-39 c (web): editar solo envía lo que cambia; borrar pregunta por su gasto", async () => {
    const onRemoved = vi.fn();
    const linked = cost({ status: "LINKED", link: { href: "/h/h1/expenses/e1", editHref: "/h/h1/expenses/e1/edit", splitSummary: "A medias", settled: false } } as unknown as Partial<Cost>);
    const server = fakeServer({ [`GET ${V1}/refuels/r1`]: () => Response.json(refuelDetail({ cost: linked })), [`PATCH ${V1}/refuels/r1`]: () => Response.json(refuelDetail({ cost: linked })), [`DELETE ${V1}/refuels/r1`]: () => Response.json({ id: "r1", deleted: true }) });
    await renderWithApp(<RefuelDetailPage household={household()} vehicleId="v1" refuelId="r1" onRemoved={onRemoved} />, { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("refuel-edit"));
    await fill(/Importe total/, "60");
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(server.writes[0]).toEqual([`PATCH ${V1}/refuels/r1`, { quantityMilli: 38_400, unitPriceMillis: 1_563, amountCents: 6_000 }]));
    await userEvent.click(await screen.findByTestId("record-remove"));
    fireEvent.click(await screen.findByLabelText(/Borrar también su gasto/));
    await userEvent.click((await screen.findAllByRole("button", { name: "Borrar", hidden: true })).at(-1) as HTMLElement);
    await waitFor(() => expect(onRemoved).toHaveBeenCalled());
    expect(server.writes[1]?.[0]).toBe(`DELETE ${V1}/refuels/r1`);
  });
});

describe("cuentakilómetros, ajustes y enlaces", () => {
  it("RF-VEH-07 y RF-VEH-50 (web): apunta una lectura, registra un cambio y no edita las que vienen de otro registro", async () => {
    const server = fakeServer({
      [`GET ${V1}/odometer-readings`]: () => page([reading(), reading({ id: "o0", readingDate: "2026-10-01", odometerKm: 60_000, totalKm: 60_000, source: "REFUEL", sourcePath: "/vehicles/v1/refuels/r0" })]),
      [`POST ${V1}/odometer-readings`]: () => Response.json({ ...reading(), warnings: ["ODOMETER_JUMP"] }, { status: 201 }),
      [`POST ${V1}/odometer-readings/replacement`]: () => Response.json({ ...reading({ id: "o9" }), warnings: [] }, { status: 201 }),
    });
    await renderWithApp(<OdometerPage household={household()} vehicleId="v1" />, { fetch: server.fetch });
    const rows = await screen.findAllByTestId("reading-row");
    expect(screen.getByTestId("odometer-chart")).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByRole("button", { name: /Editar/ })).toBeTruthy();
    expect(within(rows[1] as HTMLElement).queryByRole("button")).toBeNull();
    expect(within(rows[1] as HTMLElement).getByRole("link", { name: "Repostaje" }).getAttribute("href")).toBe("/h/h1/vehicles/v1/refuels/r0");
    const form = within(screen.getByTestId("reading-form"));
    fireEvent.change(form.getByLabelText("Kilómetros"), { target: { value: "61.900" } });
    await userEvent.click(form.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(server.writes[0]).toEqual([`POST ${V1}/odometer-readings`, { id: expect.any(String) as string, odometerKm: 61_900, readingDate: TODAY }]));
    expect(await screen.findByText(/Son muchos kilómetros/)).toBeTruthy();
    const swap = within(screen.getByTestId("replacement-form"));
    fireEvent.change(swap.getByLabelText("Lo último que marcó el viejo"), { target: { value: "62000" } });
    fireEvent.change(swap.getByLabelText("Lo que marca el nuevo"), { target: { value: "0" } });
    await userEvent.click(swap.getByRole("button", { name: "Guardar", hidden: true }));
    await waitFor(() => expect(server.writes[1]).toEqual([`POST ${V1}/odometer-readings/replacement`, { previousFinalKm: 62_000, odometerKm: 0, readingDate: TODAY }]));
  });

  it("RF-VEH-26 y RF-VEH-39 (ajustes, web): cambia el país, las unidades y «Añadir a Gastos»", async () => {
    const server = fakeServer({ "PUT /vehicles/settings": (_url, body) => Response.json(body) });
    await renderWithApp(<VehiclesSettingsPage household={household()} />, { fetch: server.fetch });
    await userEvent.selectOptions(await screen.findByLabelText("País"), "Otro país");
    await userEvent.selectOptions(screen.getByLabelText("Cómo se ve el consumo"), "Kilómetros por litro o kWh");
    await userEvent.click(screen.getByLabelText("Repostajes y recargas"));
    await userEvent.click(await button("Guardar"));
    expect(await screen.findByText("Ajustes guardados")).toBeTruthy();
    expect(server.writes[0]?.[1]).toMatchObject({ countryProfile: "GENERIC", consumptionFormat: "KM_PER_UNIT", createExpenseByDefault: { refuel: false, homeCharge: false } });
  });

  it("Apartado 4.4 (web): /go lleva a la ruta del registro y, si ya no existe, lo dice", async () => {
    const onFound = vi.fn();
    const server = fakeServer({ "GET /vehicles/entities/servicePlan/p1": () => Response.json({ vehicleId: "v1", path: "/vehicles/v1/service-plans" }) });
    const first = await renderWithApp(<EntityRedirectPage household={household()} entityType="servicePlan" entityId="p1" onFound={onFound} />, { fetch: server.fetch });
    await waitFor(() => expect(onFound).toHaveBeenCalledWith("/vehicles/v1/service-plans"));
    first.unmount();
    await renderWithApp(<EntityRedirectPage household={household()} entityType="refuel" entityId="nada" onFound={onFound} />, { fetch: server.fetch });
    expect((await screen.findByTestId("vehicles-missing")).textContent).toContain("ya no existe");
  });
});
