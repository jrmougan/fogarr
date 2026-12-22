import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { renderWithApp } from "@/testing/render";
import { CostsTab } from "../components/costs-tab";
import { carePlan, careTask, conflict, contact, created, daysFromToday, deworming, fakeServer, household, householdDetail, limited, medication, page, pet, TODAY, vaccination, visitCost, without } from "../testing/fixtures";
import { careSheet, costSummary, healthRecord, linkedCost, policy, service } from "../testing/fixtures-papers";
import { InsurancePage, PolicyNewPage } from "./insurance-pages";
import { PetDetailPage } from "./pet-detail-page";
import { PetEditPage } from "./pet-form-pages";
import { PetsHomePage } from "./pets-home-page";
import { CareSheetPage, HealthRecordPrintPage } from "./printable-pages";
import { VaccinationsImportPage } from "./vaccinations-import-page";

// Seguros, servicios, borrado, imprimibles, copia de pautas y carga en bloque, con los hooks y los textos de verdad.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const nothing = () => undefined;
const click = async (testId: string) => userEvent.click(await screen.findByTestId(testId));
const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole("button", { name }));
const fill = async (label: string | RegExp, value: string) => fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const formError = async () => (await screen.findByTestId("pets-form-error")).textContent;
const dialog = () => screen.getByRole("heading", { level: 2, name: /^¿|^Copiar pautas para/, hidden: true }).closest("dialog") as HTMLElement;
const inDialog = (name: string | RegExp) => within(dialog()).getByRole<HTMLButtonElement>("button", { name, hidden: true });
const withExpenses = { "GET ": () => Response.json(householdDetail(household(), { expenses: true })) };
beforeEach(() => window.localStorage.clear());

describe("borrado definitivo", () => {
  const edit = (view = household(), onRemoved = nothing) => <PetEditPage household={view} petId="p1" onSaved={nothing} onCancel={nothing} onStatus={nothing} onRemoved={onRemoved} />;

  it("RF-MAS-09 (web): hay que escribir el nombre, recomienda cambiar su situación y conserva los gastos salvo que se marque", async () => {
    const onRemoved = vi.fn();
    const server = fakeServer({ "DELETE /pets/pets/p1": () => Response.json({ ok: true }) });
    await renderWithApp(edit(household({ modules: ["pets", "expenses"] }), onRemoved), { fetch: server.fetch });
    expect((await screen.findByTestId("pet-remove-section")).textContent).toContain("cambia antes su situación");
    await click("pet-remove");
    const expenses = () => within(dialog()).getByLabelText<HTMLInputElement>(/^Borrar también sus gastos/);
    expect(expenses().checked).toBe(false);
    expect(dialog().textContent).toContain("los ya liquidados se conservan siempre");
    expect(inDialog("Borrar para siempre").disabled).toBe(true);
    await fill(/^Escribe «Nube»/, "nube");
    expect(inDialog("Borrar para siempre").disabled).toBe(true);
    // Cancelar olvida lo marcado.
    fireEvent.click(expenses());
    fireEvent.click(inDialog("Cancelar"));
    await click("pet-remove");
    expect(expenses().checked).toBe(false);
    fireEvent.click(expenses());
    await fill(/^Escribe «Nube»/, "Nube");
    fireEvent.click(inDialog("Borrar para siempre"));
    await waitFor(() => expect(onRemoved).toHaveBeenCalled());
    expect(server.writes).toEqual([["DELETE /pets/pets/p1", { confirmName: "Nube", deleteExpenses: true }]]);
  });

  it("RF-MAS-09 (web, quién): sin `canDelete` no se ofrece; sin Gastos no se habla de gastos y el error se lee", async () => {
    const cannot = await renderWithApp(edit(), { fetch: fakeServer({ "GET /pets/pets/p1": () => Response.json(pet({ canDelete: false })) }).fetch });
    await screen.findByTestId("pet-edit-form");
    expect(screen.queryByTestId("pet-remove")).toBeNull();
    cannot.unmount();
    const server = fakeServer({ "DELETE /pets/pets/p1": () => conflict("CONFIRM_NAME_MISMATCH", undefined, 422) });
    await renderWithApp(edit(), { fetch: server.fetch });
    await click("pet-remove");
    expect(within(dialog()).queryByLabelText(/^Borrar también/)).toBeNull();
    await fill(/^Escribe «Nube»/, "Nube");
    fireEvent.click(inDialog("Borrar para siempre"));
    expect(await within(dialog()).findByTestId("pets-error")).toBeTruthy();
    expect(server.writes[0]?.[1]).toEqual({ confirmName: "Nube" });
  });
});

describe("seguros", () => {
  const show = (search = {}, view = household(), handlers: { onRecord?: () => void; onRemoved?: () => void } = {}) => <InsurancePage household={view} search={search} onRecord={handlers.onRecord ?? nothing} onRemoved={handlers.onRemoved ?? nothing} />;
  const one = (overrides = {}) => ({ "GET /pets/insurance-policies/po1": () => Response.json(policy(overrides)) });

  it("RF-MAS-70 (web): la lista dice a quién cubre, su estado y cuándo se renueva, y llama a siniestros", async () => {
    const items = [policy({ pets: [{ id: "p1", name: "Nube" }, { id: "p2", name: "Lío" }] }), policy({ id: "po2", insurerName: "Otra", status: "EXPIRED", claimsPhone: null })];
    await renderWithApp(show(), { fetch: fakeServer({ "GET /pets/insurance-policies": () => page(items) }).fetch });
    const [first, second] = await screen.findAllByTestId("policy");
    expect(first?.textContent).toContain("Nube · Lío");
    expect(first?.textContent).toContain("Se renueva:");
    expect(within(first as HTMLElement).getByTestId("policy-claims").getAttribute("href")).toMatch(/^tel:/);
    expect(within(first as HTMLElement).getByRole("link", { name: "Seguros Sol" }).getAttribute("href")).toBe("/h/h1/pets/insurance?policy=po1");
    expect(within(second as HTMLElement).getByTestId("policy-status").textContent).toBe("Vencida");
    expect(within(second as HTMLElement).queryByTestId("policy-claims")).toBeNull();
  });

  it("RF-MAS-70 (alta en la web): pide aseguradora y mascota, y la renovación no puede ser anterior al inicio", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ "GET /pets/pets": () => page([pet(), pet({ id: "p2", name: "Lío" })]), "POST /pets/insurance-policies": () => created(policy()) });
    await renderWithApp(<PolicyNewPage household={household()} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await press("Guardar");
    expect(await formError()).toBe("Escribe la aseguradora");
    await fill("Aseguradora", "Seguros Sol");
    expect(await formError()).toBe("Elige al menos una mascota");
    await userEvent.click(screen.getByLabelText("Nube"));
    await userEvent.click(screen.getByLabelText("Lío"));
    await fill("Empieza el", "2026-06-01");
    await fill("Se renueva el", "2026-05-01");
    expect(await formError()).toContain("anterior al inicio");
    await fill("Se renueva el", "2027-06-01");
    await fill(/^Importe de cada pago/, "25,50");
    // Un capital asegurado pasa de lo que admite un gasto.
    await fill(/^Capital asegurado/, "1200000");
    await press("Guardar");
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("po1"));
    expect(server.writes).toEqual([["POST /pets/insurance-policies", { insurerName: "Seguros Sol", type: "LIABILITY", petIds: ["p1", "p2"], startDate: "2026-06-01", renewalDate: "2027-06-01", premiumCents: 2_550, coverageLimitCents: 120_000_000, autoRenews: true }]]);
  });

  it("RF-MAS-70 (edición en la web): envía solo lo que cambia; sin ver costes no toca la prima", async () => {
    const server = fakeServer({ ...one({ premiumCents: null }), "PATCH /pets/insurance-policies/po1": () => Response.json(policy({ status: "CANCELLED" })) });
    await renderWithApp(show({ policy: "po1" }, without("pets.cost.read")), { fetch: server.fetch });
    await click("record-edit");
    await screen.findByTestId("policy-form");
    expect(screen.queryByLabelText(/^Importe de cada pago/)).toBeNull();
    await userEvent.click(screen.getByLabelText(/^Está cancelada/));
    await press("Guardar");
    await waitFor(() => expect(server.writes).toEqual([["PATCH /pets/insurance-policies/po1", { status: "CANCELLED" }]]));
  });

  it("RF-MAS-71 («Renovada» en la web): propone un año más y envía la fecha que se ve", async () => {
    const renewalDate = daysFromToday(-2);
    const next = addToPlainDate(renewalDate, { years: 1 });
    const server = fakeServer({ ...one({ renewalDate }), "POST /pets/insurance-policies/po1/renew": () => Response.json(policy({ renewalDate: next })) });
    await renderWithApp(show({ policy: "po1" }), { fetch: server.fetch });
    expect(await screen.findByTestId("policy-due")).toBeTruthy();
    await click("policy-renew");
    expect(within(dialog()).getByLabelText<HTMLInputElement>("Próxima renovación").value).toBe(next);
    fireEvent.click(inDialog("Renovada"));
    await waitFor(() => expect(server.writes).toEqual([["POST /pets/insurance-policies/po1/renew", { renewalDate: next }]]));
  });

  it("RF-MAS-72 (web): el pago propone la prima, crea un servicio de la póliza y dice por qué no llegó a Gastos", async () => {
    const warned = visitCost({ status: "UNLINKED", warning: { reason: "NO_PERMISSION" } } as never);
    const server = fakeServer({ ...withExpenses, ...one(), "POST /pets/service-records": () => created(service({ kind: "INSURANCE_PREMIUM", policyId: "po1", cost: warned })) });
    await renderWithApp(show({ policy: "po1" }), { fetch: server.fetch });
    await click("service-new");
    expect(screen.queryByLabelText("Tipo")).toBeNull();
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Importe/).value).toBe("25,50"));
    await fill(/^Importe/, "26");
    await waitFor(() => expect(screen.getByTestId("cost-add-to-expenses")).toBeTruthy());
    await press("Guardar");
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0]).toEqual(["POST /pets/service-records", { id: expect.any(String), kind: "INSURANCE_PREMIUM", title: "Seguro de Seguros Sol", startDate: TODAY, policyId: "po1", cost: { amountCents: 2_600, date: TODAY, paidByMemberId: "m1", createExpense: true } }]);
    expect((await screen.findByTestId("pets-saved")).textContent).toMatch(/^Guardado\. ./);
  });

  it("RF-MAS-70 y RF-MAS-72 (permisos en la web): sin gestionar no se edita; sin ver costes no hay prima ni pagos", async () => {
    const readOnly = one({ canUpdate: false, canDelete: false, premiumCents: null });
    const server = fakeServer(readOnly);
    await renderWithApp(show({ policy: "po1" }, without("pets.cost.read", "pets.insurance.manage", "pets.supply.manage")), { fetch: server.fetch });
    expect((await screen.findByTestId("policy-claims")).textContent).toContain("900 111 222");
    for (const testId of ["policy-renew", "record-edit", "record-remove", "services", "service-new"]) expect(screen.queryByTestId(testId), testId).toBeNull();
    expect(server.reads.some((read) => read.includes("service-records"))).toBe(false);
  });

  it("RF-MAS-70 (web): los papeles de la ficha enseñan sus seguros solo a quien puede verlos", async () => {
    const papers = (view: ReturnType<typeof household>) => <PetDetailPage household={view} petId="p1" tab="papers" onTab={nothing} />;
    const server = fakeServer({ "GET /pets/insurance-policies": () => page([policy()]) });
    const first = await renderWithApp(papers(household()), { fetch: server.fetch });
    expect(await screen.findByTestId("policy")).toBeTruthy();
    expect(server.reads.some((read) => read.startsWith("GET /pets/insurance-policies") && read.includes("petId=p1"))).toBe(true);
    first.unmount();
    await renderWithApp(papers(limited()), { fetch: fakeServer().fetch });
    await screen.findByTestId("papers-tab");
    expect(screen.queryByTestId("pet-insurance")).toBeNull();
  });
});

describe("servicios y gasto", () => {
  const tab = (view = household(), record?: string, onRecord: (id: string | undefined) => void = nothing, animal = pet()) => <CostsTab household={view} pet={animal} record={record} onRecord={onRecord} />;

  it("RF-MAS-112 (web): una residencia lleva inicio y fin, y su nombre sigue al tipo hasta que se escribe otro", async () => {
    const server = fakeServer({ "POST /pets/service-records": () => created(service()) });
    await renderWithApp(tab(), { fetch: server.fetch });
    await click("service-new");
    expect(screen.getByLabelText<HTMLInputElement>("Nombre").value).toBe("Peluquería");
    expect(screen.queryByLabelText("Hasta")).toBeNull();
    await fill("Tipo", "BOARDING");
    expect(screen.getByLabelText<HTMLInputElement>("Nombre").value).toBe("Residencia");
    await fill(/^Importe/, "80");
    // Pasar por una fecha futura no borra el importe ya escrito.
    await fill("Desde", daysFromToday(1));
    expect(screen.getByLabelText<HTMLInputElement>(/^Importe/).value).toBe("80");
    await fill("Desde", "2026-12-05");
    await fill("Hasta", "2026-12-01");
    await press("Guardar");
    expect(await formError()).toContain("anterior al primero");
    await fill("Hasta", "2026-12-08");
    await press("Guardar");
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0]).toEqual(["POST /pets/service-records", { id: expect.any(String), petId: "p1", kind: "BOARDING", title: "Residencia", startDate: "2026-12-05", endDate: "2026-12-08", cost: { amountCents: 8_000, date: "2026-12-05", paidByMemberId: "m1", createExpense: false } }]);
  });

  it("RF-MAS-112 (web, reserva): con fecha futura no pide coste salvo que ya se haya pagado, y propone la fecha de hoy; reintentar lleva el mismo id", async () => {
    let fails = true;
    const server = fakeServer({ "POST /pets/service-records": () => (fails ? Response.error() : created(service())) });
    await renderWithApp(tab(), { fetch: server.fetch });
    await click("service-new");
    await fill("Tipo", "BOARDING");
    await fill("Desde", daysFromToday(1));
    await fill("Tipo", "FEE");
    await press("Guardar");
    expect(await formError()).toContain("no pueden llevar una fecha futura");
    await fill("Tipo", "BOARDING");
    expect(screen.queryByLabelText(/^Importe/)).toBeNull();
    expect(screen.getByTestId("service-booking-hint").textContent).toContain("Señal y resto");
    await click("pets-cost-toggle");
    await fill(/^Importe/, "30");
    await press("Guardar");
    await waitFor(() => expect(server.writes.length).toBeGreaterThan(0));
    fails = false;
    await screen.findByRole("alert");
    await press("Guardar");
    await waitFor(() => expect(server.writes.length).toBeGreaterThan(1));
    const sent = server.writes.map(([, body]) => body as { id: string });
    expect(sent.at(-1)).toMatchObject({ kind: "BOARDING", startDate: daysFromToday(1), cost: { amountCents: 3_000, date: daysFromToday(0) } });
    expect(new Set(sent.map((body) => body.id)).size).toBe(1);
  });

  it("RF-MAS-112 (web, cancelar): conserva el gasto salvo que se diga que lo han devuelto, y la fila dice cómo está", async () => {
    const booked = service({ startDate: daysFromToday(5), canCancel: true, cost: linkedCost() });
    const server = fakeServer({ "GET /pets/service-records": () => page([booked, service({ id: "se2", cancelledOn: "2026-12-02" })]), "GET /pets/service-records/se1": () => Response.json(booked), "POST /pets/service-records/se1/cancel": () => Response.json({ ...booked, canCancel: false, cancelledOn: "2026-12-03" }) });
    await renderWithApp(tab(household(), "se1"), { fetch: server.fetch });
    await screen.findAllByTestId("service-booked");
    expect(screen.getByTestId("service-cancelled").textContent).toBe("Cancelada");
    await click("service-cancel");
    expect(screen.getByTestId<HTMLInputElement>("service-refunded").checked).toBe(false);
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancelar la reserva", hidden: true }));
    await waitFor(() => expect(server.writes).toEqual([["POST /pets/service-records/se1/cancel", { refunded: false }]]));
  });

  it("RF-MAS-112 y RF-MAS-115 (web): `?record=` lo destaca con su gasto, y al borrarlo pregunta por él", async () => {
    const onRecord = vi.fn();
    const server = fakeServer({ "GET /pets/service-records": () => page([service()]), "GET /pets/service-records/se1": () => Response.json(service({ cost: linkedCost() })), "DELETE /pets/service-records/se1": () => Response.json({ ok: true }) });
    await renderWithApp(tab(household(), "se1", onRecord), { fetch: server.fetch });
    const detail = await screen.findByTestId("service-detail");
    expect((await within(detail).findByTestId("cost-badge")).textContent).toContain("Ajustar reparto");
    await click("record-remove");
    fireEvent.click(within(dialog()).getByRole("checkbox", { hidden: true }));
    fireEvent.click(inDialog("Borrar"));
    await waitFor(() => expect(onRecord).toHaveBeenCalledWith(undefined));
    expect(server.writes).toEqual([["DELETE /pets/service-records/se1", { deleteExpense: false }]]);
  });

  it("RF-MAS-112 (edición en la web): envía solo lo que cambia", async () => {
    const server = fakeServer({ "GET /pets/service-records/se1": () => Response.json(service({ cost: linkedCost() })), "PATCH /pets/service-records/se1": () => Response.json(service()) });
    await renderWithApp(tab(household(), "se1"), { fetch: server.fetch });
    await click("service-edit");
    await fill("Nombre", "Corte");
    await press("Guardar");
    await waitFor(() => expect(server.writes).toEqual([["PATCH /pets/service-records/se1", { title: "Corte" }]]));
  });

  it("RF-MAS-112 (permisos en la web): sin gestionar, o si la mascota ya no está, no se añaden", async () => {
    const first = await renderWithApp(tab(without("pets.supply.manage")), { fetch: fakeServer().fetch });
    await screen.findByTestId("services-empty");
    expect(screen.queryByTestId("service-new")).toBeNull();
    first.unmount();
    await renderWithApp(tab(household(), undefined, nothing, pet({ status: "DECEASED" })), { fetch: fakeServer().fetch });
    await screen.findByTestId("services-empty");
    expect(screen.queryByTestId("service-new")).toBeNull();
  });

  it("RF-MAS-114 (web): por mascota, «Compartidos» y lo de registros borrados, por periodos; sin ver costes, nada", async () => {
    const home = (view: ReturnType<typeof household>) => <PetsHomePage household={view} search={{}} onFormer={nothing} />;
    const server = fakeServer({ "GET /pets/costs/summary": () => Response.json(costSummary({ totalCents: 10_000, pets: [{ petId: "p1", petName: "Nube", amountCents: 7_000 }], sharedCents: 2_500, otherCents: 500 })) });
    const first = await renderWithApp(home(household()), { fetch: server.fetch });
    expect((await screen.findByTestId("cost-summary-total")).textContent).toMatch(/100,00/);
    expect(screen.getByTestId("cost-summary-pet").textContent).toMatch(/Nube.*70,00/);
    expect(screen.getByTestId("cost-summary-shared").textContent).toMatch(/Compartidos.*25,00/);
    expect(screen.getByTestId("cost-summary-other").textContent).toMatch(/5,00/);
    expect(server.reads.some((read) => read.includes(`from=${TODAY.slice(0, 4)}-01-01`))).toBe(true);
    await fill("Periodo", "total");
    await waitFor(() => expect(server.reads).toContain("GET /pets/costs/summary"));
    first.unmount();
    const blind = fakeServer();
    await renderWithApp(home(without("pets.cost.read")), { fetch: blind.fetch });
    await screen.findByTestId("pet-card");
    expect(screen.queryByTestId("cost-summary")).toBeNull();
    expect(blind.reads.some((read) => read.includes("costs/summary"))).toBe(false);
  });
});

describe("cartilla en papel y pautas de otra mascota", () => {
  const show = (onSaved = nothing, view = household()) => <VaccinationsImportPage household={view} petId="p1" onSaved={onSaved} onCancel={nothing} />;
  const row = (index: number) => within(screen.getAllByTestId("import-row")[index] as HTMLElement);
  const type = (index: number, label: RegExp, value: string) => fireEvent.change(row(index).getByLabelText(label), { target: { value } });

  it("RF-MAS-24 (web): cada fila dice su error y no se envía nada hasta que todas valen; las vacías no cuentan", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ "POST /pets/vaccinations/bulk": () => created({ items: [] }) });
    await renderWithApp(show(onSaved), { fetch: server.fetch });
    await screen.findByTestId("vaccinations-import-form");
    await press("Guardar");
    expect(await formError()).toBe("Escribe al menos una vacuna");
    type(0, /^Fecha/, "2025-03-01");
    type(0, /^Vacuna/, "Vacuna A");
    type(0, /^Lote/, "L1");
    type(1, /^Fecha/, daysFromToday(1));
    type(1, /^Vacuna/, "Vacuna B");
    type(2, /^Fecha/, "2024-03-01");
    await press("Guardar 3 vacunas");
    expect(row(0).queryByTestId("import-row-error")).toBeNull();
    expect(row(1).getByTestId("import-row-error").textContent).toContain("hoy o un día anterior");
    expect(row(2).getByTestId("import-row-error").textContent).toBe("Escribe el nombre de la vacuna");
    expect(server.writes).toEqual([]);
    type(1, /^Fecha/, "2024-09-01");
    await userEvent.click(row(2).getByTestId("import-remove"));
    await click("import-add");
    expect(screen.getAllByTestId("import-row")).toHaveLength(3);
    await press("Guardar 2 vacunas");
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(server.writes).toEqual([["POST /pets/vaccinations/bulk", { petId: "p1", items: [{ administeredOn: "2025-03-01", name: "Vacuna A", batchNumber: "L1" }, { administeredOn: "2024-09-01", name: "Vacuna B" }] }]]);
  });

  it("RF-MAS-24 (web): si el servidor la rechaza, lo escrito sigue ahí y dice que no se ha guardado nada", async () => {
    await renderWithApp(show(), { fetch: fakeServer({ "POST /pets/vaccinations/bulk": () => conflict("PET_NOT_ACTIVE") }).fetch });
    await screen.findByTestId("vaccinations-import-form");
    type(0, /^Fecha/, "2025-03-01");
    type(0, /^Vacuna/, "Vacuna A");
    await press("Guardar 1 vacuna");
    expect(await screen.findByText(/No se ha guardado ninguna/)).toBeTruthy();
    expect(row(0).getByLabelText<HTMLInputElement>(/^Vacuna/).value).toBe("Vacuna A");
  });

  const health = (view = household()) => <PetDetailPage household={view} petId="p1" tab="health" onTab={nothing} />;
  const twoPets = { "GET /pets/pets": () => page([pet(), pet({ id: "p2", name: "Lío" })]) };
  const plans = (items: ReturnType<typeof carePlan>[]) => ({ "GET /pets/care-plans": (url: URL) => page(items.filter((plan) => !url.searchParams.get("petId") || plan.petId === url.searchParams.get("petId"))) });

  it("RF-MAS-35 (web): copia las elegidas de otra mascota, avisa de que van sin fechas y no propone las que ya tiene", async () => {
    const server = fakeServer({ ...twoPets, ...plans([carePlan(), carePlan({ id: "x1", petId: "p2", name: "vacuna a" }), carePlan({ id: "x2", petId: "p2", name: "Vacuna B" })]), "POST /pets/care-plans/copy": () => created({ items: [] }) });
    await renderWithApp(health(), { fetch: server.fetch });
    await click("care-plans-copy");
    expect(screen.getByTestId("care-plans-copy-hint").textContent).toContain("sin fechas");
    expect(within(dialog()).getByLabelText<HTMLInputElement>(/^vacuna a/).checked).toBe(false);
    expect(within(dialog()).getByLabelText<HTMLInputElement>(/^Vacuna B/).checked).toBe(true);
    fireEvent.click(inDialog("Copiar 1 pauta"));
    await waitFor(() => expect(server.writes).toEqual([["POST /pets/care-plans/copy", { petId: "p1", carePlanIds: ["x2"] }]]));
  });

  it("RF-MAS-35 (web, cuándo): no se ofrece si ninguna otra tiene pautas, ni sin permiso", async () => {
    const first = await renderWithApp(health(), { fetch: fakeServer({ ...twoPets, ...plans([carePlan()]) }).fetch });
    await screen.findByTestId("care-plan");
    expect(screen.queryByTestId("care-plans-copy")).toBeNull();
    first.unmount();
    await renderWithApp(health(limited()), { fetch: fakeServer({ ...twoPets, ...plans([carePlan(), carePlan({ id: "x2", petId: "p2" })]) }).fetch });
    await screen.findByTestId("care-plan");
    expect(screen.queryByTestId("care-plans-copy")).toBeNull();
    expect(screen.queryByTestId("health-import")).toBeNull();
    expect(screen.getByTestId("health-print").getAttribute("href")).toBe("/h/h1/pets/p1/health-record");
  });
});

describe("imprimibles", () => {
  it("RF-MAS-23 (web): identificación, vacunas, desparasitaciones y tratamientos; el botón imprime y no sale en papel", async () => {
    const print = vi.fn();
    vi.stubGlobal("print", print);
    const data = healthRecord({ pet: pet({ allergies: "Alergia A" }), vaccinations: [vaccination({ productName: "Producto A", batchNumber: "L1" })], dewormings: [deworming()], medications: [medication()], truncated: true });
    await renderWithApp(<HealthRecordPrintPage household={household()} petId="p1" />, { fetch: fakeServer({ "GET /pets/pets/p1/health-record": () => Response.json(data) }).fetch });
    expect((await screen.findByTestId("print-identification")).textContent).toContain("941000000000001");
    expect(screen.getByTestId("print-alerts").textContent).toContain("Alergia A");
    expect(screen.getByTestId("print-vaccinations").textContent).toMatch(/Vacuna A.*Producto A.*L1/);
    expect(screen.getByTestId("print-dewormings").textContent).toContain("Interna");
    expect(screen.getByTestId("print-medications").textContent).toContain("Pastilla A");
    expect(screen.getByText(/más registros de los que caben/)).toBeTruthy();
    expect(screen.getByTestId("print-sheet").textContent).not.toContain("€");
    expect(screen.getByTestId("print").closest(".print\\:hidden")).toBeTruthy();
    await click("print");
    expect(print).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("RF-MAS-122 (web): alergias, comida, rutinas, medicación, veterinario habitual y de urgencias, y seguro", async () => {
    const data = careSheet({
      pet: pet({ allergies: "Alergia A", primaryVetContactId: "c1", primaryVetContact: contact() }),
      diet: { id: "d1", petId: "p1", foodName: "Pienso A", brand: null, foodType: "DRY", dailyAmountGrams: 300, mealsPerDay: 2, mealTimes: ["08:00", "20:00"], supplyId: null, supplyName: null, startDate: "2026-01-01", endDate: null, notes: null, createdByMemberId: "m1", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", canUpdate: true, canDelete: true },
      careTasks: [careTask()],
      medications: [medication({ dose: "Media", instructions: "Con agua" })],
      insurance: [{ insurerName: "Seguros Sol", policyNumber: "A-1", claimsPhone: "900 111 222" }],
    });
    const server = fakeServer({ "GET /pets/pets/p1/care-sheet": () => Response.json(data), "GET /contacts": () => page([{ id: "c2", kind: "vetEmergency", name: "Urgencias Luna", phone: "600 999 888", phoneAlt: null, emergencyPhone: null }]) });
    await renderWithApp(<CareSheetPage household={household()} petId="p1" />, { fetch: server.fetch });
    expect((await screen.findByTestId("print-alerts")).textContent).toContain("Alergia A");
    expect(screen.getByTestId("print-diet").textContent).toMatch(/Pienso A.*300 g.*2 comidas al día · 08:00, 20:00/);
    expect(screen.getByTestId("print-routines").textContent).toContain("Paseo de la mañana · Todos los días a las 08:00");
    expect(screen.getByTestId("print-medications").textContent).toMatch(/Media.*Con agua/);
    expect(screen.getByTestId("print-insurance").textContent).toContain("siniestros 900 111 222");
    await waitFor(() => expect(screen.getByTestId("print-vets").textContent).toMatch(/Clínica Sol · 600 111 222.*Urgencias Luna · 600 999 888/));
    expect(server.reads.some((read) => read.startsWith("GET /contacts") && read.includes("kind=vetEmergency"))).toBe(true);
    expect(screen.getByTestId("print-sheet").textContent).not.toContain("€");
  });
});
