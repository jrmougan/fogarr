import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/testing/render";
import { IssueSection } from "../components/issue-section";
import { ObligationsSection } from "../components/obligations-section";
import { conflict, daysFromToday, fakeServer, household, householdDetail, page, servicePlan, serviceRecordDetail, settings, TODAY, vehicle, without } from "../testing/fixtures";
import { fine, issue, otherCost, tax } from "../testing/fixtures-obligations";
import { FineNewPage, FinePage, FinesPage } from "./fine-pages";
import { IssueNewPage, IssuePage, IssuesPage } from "./issue-pages";
import { parseServiceRecordNewSearch } from "./issue-search";
import { OtherCostNewPage, OtherCostPage } from "./other-cost-pages";
import { ServiceRecordNewPage, ServiceRecordPage } from "./service-record-pages";
import { TaxesPage, TaxNewPage, TaxPage } from "./tax-pages";

// Averías, impuesto, multas y otros costes, con los hooks y los textos de verdad.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const V = "/vehicles/vehicles/v1";
const nothing = () => undefined;
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string | RegExp) => userEvent.click(await button(name));
const click = async (testId: string) => userEvent.click(await screen.findByTestId(testId));
const fill = async (label: string | RegExp, value: string) => fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const valueOf = (label: string | RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;
/** El diálogo de ese título. jsdom no abre `<dialog>`: sigue oculto para las consultas por rol. */
const dialogOf = async (title: string) => {
  const dialog = (await screen.findByText(title)).closest("dialog") as HTMLElement;
  return { ...within(dialog), confirm: (name: string) => within(dialog).getByRole("button", { name, hidden: true }) };
};
const save = () => press("Guardar");
const formError = async () => (await screen.findByTestId("vehicles-form-error")).textContent;
const created = (body: unknown) => Response.json(body, { status: 201 });
const withExpenses = { "GET ": () => Response.json(householdDetail(household(), { expenses: true })) };
const archived = { [`GET ${V}`]: () => Response.json(vehicle({ archivedAt: "2026-12-01T00:00:00.000Z" })) };
/** Lo que puede LIMITED: ver y apuntar repostajes, lecturas y averías. */
const LIMITED = without("vehicles.record.create", "vehicles.record.update", "vehicles.record.delete", "vehicles.vehicle.update", "vehicles.log.manage");
const cost = (overrides: Record<string, unknown> = {}) => ({ id: "x1", moduleId: "vehicles", entityType: "fine", entityId: "f1", amountCents: 5_000, currency: "EUR", date: TODAY, paidByMemberId: "m1", status: "UNLINKED", link: null, ...overrides }) as never;
beforeEach(() => window.localStorage.clear());

describe("averías", () => {
  const issuePage = (view = household()) => <IssuePage household={view} vehicleId="v1" issueId="a1" editing={false} onEditing={nothing} onRemoved={nothing} />;

  it("RF-VEH-18 (web): pide qué pasa y, tras un fallo, el reintento lleva el mismo identificador", async () => {
    const onSaved = vi.fn();
    let attempts = 0;
    const server = fakeServer({ [`POST ${V}/issues`]: () => (++attempts === 1 ? conflict("INTERNAL_SERVER_ERROR", undefined, 500) : created({ ...issue(), warnings: ["ODOMETER_JUMP"] })) });
    await renderWithApp(<IssueNewPage household={LIMITED} vehicleId="v1" onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await screen.findByTestId("issue-form");
    await save();
    expect(await formError()).toContain("qué le pasa");
    await fill("Qué le pasa", "No enciende el faro");
    await fill("Gravedad", "HIGH");
    await fill(/^Kilómetros/, "61.300");
    await save();
    await waitFor(() => expect(server.writes).toHaveLength(1));
    await waitFor(async () => expect((await button("Guardar")).hasAttribute("disabled")).toBe(false));
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("a1"));
    const [first, second] = server.writes.map(([, body]) => body as { id: string });
    expect(first).toMatchObject({ title: "No enciende el faro", severity: "HIGH", occurredDate: TODAY, odometerKm: 61_300, description: null });
    expect(first?.id).toBeTruthy();
    expect(second).toEqual(first);
  });

  it("RF-VEH-18 b (web): la lista separa las cerradas y la ficha del vehículo enseña las abiertas", async () => {
    const server = fakeServer({ [`GET ${V}/issues`]: () => page([issue({ severity: "IMMOBILIZED" }), issue({ id: "a2", title: "Ruido", status: "RESOLVED", resolvedDate: TODAY })]) });
    const { unmount } = await renderWithApp(<IssuesPage household={household()} vehicleId="v1" />, { fetch: server.fetch });
    const open = within(await screen.findByTestId("issues-open"));
    expect(open.getByTestId("issue-severity").textContent).toBe("No puede circular");
    expect(open.getByRole("link").getAttribute("href")).toBe("/h/h1/vehicles/v1/issues/a1");
    expect(within(screen.getByTestId("issues-closed")).getByTestId("issue-item").textContent).toContain("Resuelta");
    unmount();
    await renderWithApp(<IssueSection household={household()} vehicle={vehicle({ openIssues: [issue()] })} />, { fetch: server.fetch });
    expect(screen.getByTestId("issue-item").getAttribute("data-issue")).toBe("No enciende el faro");
    expect(screen.getByTestId("issue-new").getAttribute("href")).toBe("/h/h1/vehicles/v1/issues/new");
  });

  it("RF-VEH-18 (web): marcarla como resuelta pide el día, nunca anterior a la avería ni futuro", async () => {
    const server = fakeServer({ [`GET ${V}/issues/a1`]: () => Response.json(issue()), [`PATCH ${V}/issues/a1`]: () => Response.json({ ...issue({ status: "RESOLVED" }), warnings: [] }) });
    await renderWithApp(issuePage(), { fetch: server.fetch });
    await click("issue-to-RESOLVED");
    const dialog = await dialogOf("¿Ya está resuelta?");
    const confirm = dialog.confirm("Marcar como resuelta");
    for (const day of [daysFromToday(-4), daysFromToday(1)]) {
      await fill("Resuelta el día", day);
      expect(confirm.hasAttribute("disabled")).toBe(true);
    }
    await fill("Resuelta el día", daysFromToday(-1));
    await userEvent.click(confirm);
    await waitFor(() => expect(server.writes).toEqual([[`PATCH ${V}/issues/a1`, { status: "RESOLVED", resolvedDate: daysFromToday(-1) }]]));
  });

  it("RF-VEH-19 (web): la resuelta enlaza su reparación con su coste, y reabrirla solo cambia el estado", async () => {
    const repaired = issue({ status: "RESOLVED", resolvedDate: TODAY, repairs: [{ id: "s1", title: "Cambio de bombilla", serviceDate: TODAY, amountCents: 2_500 }] });
    const server = fakeServer({ [`GET ${V}/issues/a1`]: () => Response.json(repaired), [`PATCH ${V}/issues/a1`]: () => Response.json({ ...issue(), warnings: [] }) });
    await renderWithApp(issuePage(), { fetch: server.fetch });
    const repairs = await screen.findByTestId("issue-repairs");
    expect(within(repairs).getByRole("link").getAttribute("href")).toBe("/h/h1/vehicles/v1/service-records/s1");
    await waitFor(() => expect(repairs.textContent).toContain("25,00"));
    expect(screen.queryByTestId("issue-repair")).toBeNull();
    await click("issue-to-OPEN");
    await waitFor(() => expect(server.writes).toEqual([[`PATCH ${V}/issues/a1`, { status: "OPEN" }]]));
  });

  it("RF-VEH-19 (web): «Registrar reparación» abre una intervención REPAIR enlazada, sin dar por hecho ningún plan", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ [`GET ${V}/issues/a1`]: () => Response.json(issue()), [`GET ${V}/service-plans`]: () => page([servicePlan({ status: "OVERDUE" })]), [`POST ${V}/service-records`]: () => created(serviceRecordDetail()) });
    const { unmount } = await renderWithApp(issuePage(), { fetch: server.fetch });
    expect((await screen.findByTestId("issue-repair")).getAttribute("href")).toBe("/h/h1/vehicles/v1/service-records/new?issue=a1");
    unmount();
    await renderWithApp(<ServiceRecordNewPage household={household()} vehicleId="v1" issueId="a1" onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    expect((await screen.findByTestId("service-record-issue")).textContent).toContain("queda resuelta");
    expect(valueOf("Qué se ha hecho")).toBe("No enciende el faro");
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("s1"));
    expect(server.writes[0]?.[1]).toMatchObject({ kind: "REPAIR", issueId: "a1", title: "No enciende el faro", servicePlanIds: [] });
  });

  it("RF-VEH-19 (web): la intervención enlaza la avería que arregla; `?issue=` mal copiado se ignora", async () => {
    const server = fakeServer({ [`GET ${V}/service-records/s1`]: () => Response.json(serviceRecordDetail({ issue: { id: "a1", title: "No enciende el faro" } })) });
    await renderWithApp(<ServiceRecordPage household={household()} vehicleId="v1" serviceRecordId="s1" editing={false} onEditing={nothing} onRemoved={nothing} />, { fetch: server.fetch });
    expect((await screen.findByTestId("service-record-issue-link")).getAttribute("href")).toBe("/h/h1/vehicles/v1/issues/a1");
    expect(parseServiceRecordNewSearch({ plan: "p1", issue: "a1" })).toEqual({ plan: "p1", issue: "a1" });
    expect(parseServiceRecordNewSearch({ issue: 3 })).toEqual({});
  });

  it("RF-VEH-18 (web): LIMITED cambia las suyas pero no registra reparaciones; las ajenas, solo las ve", async () => {
    const own = fakeServer({ [`GET ${V}/issues/a1`]: () => Response.json(issue()) });
    const { unmount } = await renderWithApp(issuePage(LIMITED), { fetch: own.fetch });
    await screen.findByTestId("issue-edit");
    expect(screen.queryByTestId("issue-repair")).toBeNull();
    unmount();
    const other = fakeServer({ [`GET ${V}/issues/a1`]: () => Response.json(issue({ canUpdate: false, canDelete: false })) });
    await renderWithApp(issuePage(LIMITED), { fetch: other.fetch });
    await screen.findByTestId("issue-status");
    for (const id of ["issue-actions", "issue-edit", "record-remove"]) expect(screen.queryByTestId(id)).toBeNull();
  });
});

describe("impuesto de circulación", () => {
  const taxPage = <TaxPage household={household()} vehicleId="v1" taxPaymentId="t1" editing={false} onEditing={nothing} onRemoved={nothing} />;

  it("RF-VEH-25 (web): pendiente viaja sin pago ni coste; pagado, con los dos", async () => {
    const server = fakeServer({ ...withExpenses, [`POST ${V}/tax-payments`]: () => created({ ...tax(), next: null }) });
    const newPage = <TaxNewPage household={household()} vehicleId="v1" onSaved={nothing} onCancel={nothing} />;
    const { unmount } = await renderWithApp(newPage, { fetch: server.fetch });
    await fill("Año", "2027");
    await fill(/^Importe previsto/, "120");
    expect(screen.queryByTestId("cost-field")).toBeNull();
    await save();
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0]?.[1]).toEqual({ year: 2027, dueDate: null, municipality: null, notes: null, amountCents: 12_000 });
    unmount();
    await renderWithApp(newPage, { fetch: server.fetch });
    await userEvent.click(await screen.findByLabelText("Ya está pagado"));
    await save();
    expect(await formError()).toContain("importe");
    await fill(/^Importe pagado/, "120");
    await fill("Fecha del pago", daysFromToday(1));
    await save();
    expect(await formError()).toContain("no puede ser futura");
    await fill("Fecha del pago", TODAY);
    await waitFor(() => expect((screen.getByTestId("cost-add-to-expenses") as HTMLInputElement).checked).toBe(true));
    await save();
    await waitFor(() => expect(server.writes).toHaveLength(2));
    expect(server.writes[1]?.[1]).toMatchObject({ paidOn: TODAY, amountCents: 12_000, cost: { paidByMemberId: "m1", createExpense: true } });
  });

  it("RF-VEH-25 b (web): pagar propone el importe estimado, no admite fechas futuras y enseña el del año siguiente", async () => {
    let paid = false;
    const now = () => (paid ? tax({ paidOn: TODAY, amountCents: 12_500 }) : tax({ isAmountEstimated: true }));
    const server = fakeServer({
      [`GET ${V}/tax-payments/t1`]: () => Response.json(now()),
      [`GET ${V}/tax-payments`]: () => page(paid ? [tax({ id: "t2", year: 2027, isAmountEstimated: true }), now()] : [now()]),
      [`POST ${V}/tax-payments/t1/pay`]: () => {
        paid = true;
        return Response.json({ ...now(), next: null });
      },
    });
    await renderWithApp(taxPage, { fetch: server.fetch });
    await click("tax-pay");
    expect(valueOf(/^Importe pagado/)).toBe("120,00");
    expect(screen.getByText(/Copiado del año anterior/)).toBeTruthy();
    await fill("Fecha del pago", daysFromToday(1));
    await press("Marcar como pagado");
    expect(await formError()).toContain("no puede ser futura");
    await fill("Fecha del pago", TODAY);
    await fill(/^Importe pagado/, "125");
    await press("Marcar como pagado");
    expect(within(await screen.findByTestId("tax-next")).getByRole("link").getAttribute("href")).toBe("/h/h1/vehicles/v1/taxes/t2");
    expect(server.writes).toHaveLength(1);
    expect(server.writes[0]?.[1]).toMatchObject({ paidOn: TODAY, amountCents: 12_500 });
  });

  it("RF-VEH-25 (web): volver a pendiente avisa de que se borra el coste", async () => {
    const server = fakeServer({ [`GET ${V}/tax-payments/t1`]: () => Response.json(tax({ paidOn: TODAY })), [`GET ${V}/tax-payments`]: () => page([]), [`PATCH ${V}/tax-payments/t1`]: () => Response.json(tax()) });
    await renderWithApp(taxPage, { fetch: server.fetch });
    await click("payment-reopen");
    const dialog = await dialogOf("¿Devolver a pendiente el impuesto de 2026?");
    expect(dialog.getByText(/su coste/)).toBeTruthy();
    await userEvent.click(dialog.confirm("Volver a pendiente"));
    await waitFor(() => expect(server.writes).toEqual([[`PATCH ${V}/tax-payments/t1`, { paidOn: null }]]));
  });

  it("RF-VEH-25 c (web): el año repetido se explica, y el pendiente fuera de plazo se dice con palabras", async () => {
    const server = fakeServer({ [`POST ${V}/tax-payments`]: () => conflict("TAX_YEAR_EXISTS"), [`GET ${V}/tax-payments`]: () => page([tax({ dueDate: daysFromToday(-1) })]) });
    const { unmount } = await renderWithApp(<TaxNewPage household={household()} vehicleId="v1" onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await screen.findByTestId("tax-form");
    await save();
    expect(await formError()).toBeTruthy();
    unmount();
    await renderWithApp(<TaxesPage household={household()} vehicleId="v1" />, { fetch: server.fetch });
    expect((await screen.findByTestId("tax-status")).textContent).toBe("Fuera de plazo");
  });
});

describe("multas", () => {
  const finePage = <FinePage household={household()} vehicleId="v1" fineId="f1" editing={false} onEditing={nothing} onRemoved={nothing} />;

  it("RF-VEH-27 a (web): con la notificación propone 20 días y la mitad, y respeta lo que se corrija", async () => {
    const server = fakeServer({ "GET /vehicles/settings": () => Response.json(settings({ countryProfile: "ES" })), [`POST ${V}/fines`]: () => created(fine()) });
    await renderWithApp(<FineNewPage household={household()} vehicleId="v1" onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await waitFor(() => expect(server.reads).toContain("GET /vehicles/settings"));
    await fill("Motivo", "Exceso de velocidad");
    await fill(/^Importe completo/, "100");
    await fill("Fecha de la infracción", daysFromToday(-12));
    expect(valueOf("Último día de pronto pago")).toBe("");
    await fill("Fecha de la notificación", daysFromToday(-5));
    await waitFor(() => expect(valueOf("Último día de pronto pago")).toBe(daysFromToday(15)));
    expect(valueOf(/^Importe con pronto pago/)).toBe("50,00");
    expect(screen.getByTestId("fine-proposed").textContent).toContain("Propuesta");
    await fill(/^Importe con pronto pago/, "60");
    await fill(/^Importe completo/, "200");
    expect(valueOf(/^Importe con pronto pago/)).toBe("60");
    await screen.findByRole("option", { name: "Bea" });
    await fill("Quién conducía", "m2");
    await save();
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0]?.[1]).toMatchObject({ description: "Exceso de velocidad", fullAmountCents: 20_000, reducedAmountCents: 6_000, reducedUntilDate: daysFromToday(15), driverMemberId: "m2", pointsDeducted: 0 });
    expect(server.writes[0]?.[1]).not.toHaveProperty("cost");
  });

  it("RF-VEH-27 c y RF-VEH-28 (web): pagar propone el importe de ese día y «Añadir a Gastos», desmarcada", async () => {
    let paid = false;
    const server = fakeServer({
      ...withExpenses,
      [`GET ${V}/fines/f1`]: () => Response.json(paid ? fine({ status: "PAID", paidOn: daysFromToday(-2), amountCents: 5_000, cost: cost() }) : fine()),
      [`POST ${V}/fines/f1/pay`]: () => {
        paid = true;
        return Response.json(fine({ status: "PAID", paidOn: daysFromToday(-2), amountCents: 5_000, cost: cost() }));
      },
    });
    await renderWithApp(finePage, { fetch: server.fetch });
    await click("fine-pay");
    // El pronto pago acabó hace dos días.
    expect(valueOf(/^Importe pagado/)).toBe("100,00");
    await fill("Fecha del pago", daysFromToday(-2));
    expect(valueOf(/^Importe pagado/)).toBe("50,00");
    await waitFor(() => expect((screen.getByTestId("cost-add-to-expenses") as HTMLInputElement).checked).toBe(false));
    await press("Marcar como pagada");
    await screen.findByTestId("payment-reopen");
    expect(server.writes).toEqual([[`POST ${V}/fines/f1/pay`, { paidOn: daysFromToday(-2), amountCents: 5_000, cost: { paidByMemberId: "m1", createExpense: false } }]]);
    expect(screen.getByTestId("fine-status").textContent).toBe("Pagada");
  });

  it("RF-VEH-28 a (web): si los ajustes lo dicen, «Añadir a Gastos» sale marcada", async () => {
    const marked = settings();
    const server = fakeServer({ ...withExpenses, "GET /vehicles/settings": () => Response.json({ ...marked, createExpenseByDefault: { ...marked.createExpenseByDefault, fine: true } }), [`GET ${V}/fines/f1`]: () => Response.json(fine()) });
    await renderWithApp(finePage, { fetch: server.fetch });
    await click("fine-pay");
    await waitFor(() => expect((screen.getByTestId("cost-add-to-expenses") as HTMLInputElement).checked).toBe(true));
  });

  it("RF-VEH-27 (web): recurrir y volver a pendiente mandan el estado que se quiere", async () => {
    let status = "PENDING";
    const server = fakeServer({
      [`GET ${V}/fines/f1`]: () => Response.json(fine({ status })),
      [`PATCH ${V}/fines/f1`]: (_url, body) => {
        status = (body as { status: string }).status;
        return Response.json(fine({ status }));
      },
    });
    await renderWithApp(finePage, { fetch: server.fetch });
    await click("fine-appeal");
    await click("fine-pending");
    await screen.findByTestId("fine-appeal");
    expect(server.writes.map(([, body]) => body)).toEqual([{ status: "APPEALED" }, { status: "PENDING" }]);
  });

  it("RF-VEH-27 (web): en la lista, el pronto pago solo se enseña mientras vale; archivado, no se añade nada", async () => {
    const server = fakeServer({ ...archived, [`GET ${V}/fines`]: () => page([fine({ reducedUntilDate: daysFromToday(3) }), fine({ id: "f2", description: "Aparcamiento" })]) });
    await renderWithApp(<FinesPage household={household()} vehicleId="v1" />, { fetch: server.fetch });
    await waitFor(() => expect(screen.getAllByTestId("fine-item")[0]?.textContent).toContain("si se paga hasta"));
    expect(screen.getAllByTestId("fine-item")[1]?.textContent).not.toContain("si se paga hasta");
    expect(screen.queryByTestId("fine-new")).toBeNull();
  });
});

describe("otros costes", () => {
  it("RF-VEH-29 (web): el tipo sirve de descripción hasta que se escribe otra, y el importe hace falta", async () => {
    const server = fakeServer({ [`POST ${V}/other-costs`]: () => created(otherCost()) });
    await renderWithApp(<OtherCostNewPage household={household()} vehicleId="v1" onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await fill("Tipo", "TOLL");
    expect(valueOf("Descripción")).toBe("Peaje");
    await save();
    expect(await formError()).toContain("importe");
    await fill(/^Importe/, "4,50");
    await save();
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0]?.[1]).toMatchObject({ kind: "TOLL", description: "Peaje", costDate: TODAY, amountCents: 450, odometerKm: null });
  });

  it("RF-VEH-29 (web): editar manda solo lo que cambia; borrar pregunta por su gasto", async () => {
    const linked = otherCost({ cost: cost({ entityType: "otherCost", entityId: "o9", amountCents: 450, status: "LINKED" }) });
    const onRemoved = vi.fn();
    const server = fakeServer({ [`GET ${V}/other-costs/o9`]: () => Response.json(linked), [`PATCH ${V}/other-costs/o9`]: () => Response.json(linked), [`DELETE ${V}/other-costs/o9`]: () => Response.json({ id: "o9", deleted: true }) });
    const { unmount } = await renderWithApp(<OtherCostPage household={household()} vehicleId="v1" otherCostId="o9" editing onEditing={nothing} onRemoved={nothing} />, { fetch: server.fetch });
    await fill("Descripción", "Parking del centro");
    await save();
    await waitFor(() => expect(server.writes).toEqual([[`PATCH ${V}/other-costs/o9`, { description: "Parking del centro" }]]));
    unmount();
    await renderWithApp(<OtherCostPage household={household()} vehicleId="v1" otherCostId="o9" editing={false} onEditing={nothing} onRemoved={onRemoved} />, { fetch: server.fetch });
    await click("record-remove");
    const dialog = await dialogOf("¿Borrar «Aparcamiento»?");
    await userEvent.click(dialog.getByLabelText(/^Borrar también su gasto/));
    await userEvent.click(dialog.confirm("Borrar"));
    await waitFor(() => expect(onRemoved).toHaveBeenCalled());
    expect(server.writes[1]?.[0]).toBe(`DELETE ${V}/other-costs/o9`);
  });
});

describe("accesos desde la ficha", () => {
  it("RF-VEH-25, 27 y 29 (web): sin impuesto no se ofrece; las multas pendientes se cuentan", async () => {
    const server = fakeServer({ [`GET ${V}/fines`]: () => page([fine(), fine({ id: "f2", status: "PAID" })]), [`GET ${V}/tax-payments`]: () => page([tax({ id: "t2", year: 2027 }), tax()]) });
    const { unmount } = await renderWithApp(<ObligationsSection household={household()} vehicle={vehicle()} />, { fetch: server.fetch });
    // El más antiguo de los pendientes.
    await screen.findByText(/El de 2026 está pendiente/);
    await screen.findByText("1 pendiente");
    expect(screen.getByTestId("obligations-taxes").getAttribute("href")).toBe("/h/h1/vehicles/v1/taxes");
    expect(screen.getByTestId("obligations-other-costs").getAttribute("href")).toBe("/h/h1/vehicles/v1/other-costs");
    unmount();
    await renderWithApp(<ObligationsSection household={household()} vehicle={vehicle({ hasTax: false })} />, { fetch: server.fetch });
    expect(screen.queryByTestId("obligations-taxes")).toBeNull();
    expect(screen.getByTestId("obligations-fines")).toBeTruthy();
  });
});
