import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { asset, bill, conflict, contract, daysFromToday, fakeServer, household, intervention, issue, overview, page, property, task, TODAY, without } from "../testing/fixtures";
import { OpenIssuesWidget } from "../widgets/open-issues-widget";
import { AssetDetailPage } from "./asset-detail-page";
import { BillRedirectPage } from "./bill-redirect-page";
import { ContactHistoryPage } from "./contact-history-page";
import { ContractDetailPage } from "./contract-detail-page";
import { ContractNewPage } from "./contract-form-pages";
import { ContractListPage } from "./contract-list-page";
import { CostReportPage } from "./cost-report-page";
import { InterventionNewPage } from "./intervention-pages";
import { IssueDetailPage } from "./issue-detail-page";
import { IssueEditPage, IssueNewPage } from "./issue-form-pages";
import { IssueListPage } from "./issue-list-page";
import { MaintenanceHomePage } from "./maintenance-home-page";
import { PropertyDetailPage } from "./property-pages";
import { TaskNewPage } from "./task-form-page";

// Incidencias, contratos, recibos e informe, con los componentes, los hooks y los textos de verdad.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const nothing = () => undefined;
const button = (name: string | RegExp) => screen.findByRole("button", { name, hidden: true });
// jsdom no da el foco a los campos de un diálogo sin `showModal`: se cambia su valor.
const fill = async (label: string | RegExp, value: string) => fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const PLUMBER = { id: "c1", name: "Fontanería Ruiz", kind: "PLUMBER", phone: "600 111 222" } as never;
/** Lo que puede LIMITED: abrir incidencias y comentar, sin importes ni contratos. */
const LIMITED = without("maintenance.issue.update", "maintenance.issue.delete", "maintenance.contract.read", "maintenance.contract.create", "maintenance.contract.update", "maintenance.contract.delete", "maintenance.intervention.readCosts", "maintenance.intervention.create", "maintenance.task.create");
/** El hogar tal como lo da el núcleo, con Gastos activo. */
const withExpenses = () => Response.json({ ...household({ permissions: [...household().permissions, "expenses.expense.create"] }), currency: "EUR", locale: "es", modules: ["maintenance", "expenses"].map((id) => ({ id, enabled: true, allowed: true, name: id, icon: "Receipt", version: 1 })) });
beforeEach(() => window.localStorage.clear());

describe("incidencias", () => {
  const detail = (home = household()) => <IssueDetailPage household={home} issueId="s1" onRemoved={nothing} />;

  it("RF-MAN-33 (web): un reintento tras un fallo envía el mismo id: no la duplica", async () => {
    const onSaved = vi.fn();
    let attempts = 0;
    const server = fakeServer({ "POST /maintenance/issues": () => (++attempts === 1 ? conflict("INTERNAL_SERVER_ERROR", undefined, 500) : Response.json(issue(), { status: 201 })) });
    await renderWithApp(<IssueNewPage household={household()} preset={{}} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await userEvent.type(await screen.findByLabelText("¿Qué pasa?"), "Gotea el grifo");
    await userEvent.selectOptions(screen.getByLabelText("Gravedad"), "Urgente");
    await userEvent.click(await button("Guardar"));
    await screen.findByRole("alert");
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("s1"));
    const bodies = server.writes.map(([, body]) => body as { id: string });
    expect(bodies[0]).toEqual({ id: expect.any(String) as string, title: "Gotea el grifo", severity: "URGENT", propertyId: "p1" });
    expect(bodies[1]).toEqual(bodies[0]);
  });

  it("RF-MAN-16 y RF-MAN-33 (web): con un elemento en garantía avisa y la marca", async () => {
    const server = fakeServer({
      "GET /maintenance/assets/a1": () => Response.json(asset({ warranty: { status: "ACTIVE", endDate: "2099-01-01" } })),
      "GET /maintenance/assets": () => page([asset()]),
      "POST /maintenance/issues": () => Response.json(issue(), { status: 201 }),
    });
    await renderWithApp(<IssueNewPage household={household()} preset={{ assetId: "a1" }} onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    expect((await screen.findByTestId("issue-warranty")).textContent).toContain("Caldera está en garantía hasta el");
    await userEvent.type(screen.getByLabelText("¿Qué pasa?"), "No calienta");
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(server.writes[0]?.[1]).toMatchObject({ assetId: "a1", isUnderWarranty: true }));
  });

  it("RF-MAN-34 (web): pide las que siguen sin resolver y los filtros de la URL", async () => {
    const onSearch = vi.fn();
    const server = fakeServer({ "GET /maintenance/issues": () => page([issue({ severity: "URGENT" }), issue({ id: "s2", title: "Persiana", severity: "LOW" })]) });
    await renderWithApp(<IssueListPage household={household()} search={{ memberId: "m2" }} onSearch={onSearch} />, { fetch: server.fetch });
    expect((await screen.findByTestId("issues-URGENT")).textContent).toContain("Gotea el grifo");
    expect(screen.getByTestId("issues-LOW").textContent).toContain("Persiana");
    const read = server.reads.find((entry) => entry.startsWith("GET /maintenance/issues"));
    expect(read).toContain("status=UNRESOLVED");
    expect(read).toContain("assignedToMemberId=m2");
    await userEvent.selectOptions(screen.getByLabelText("Estado"), "Resuelta");
    expect(onSearch).toHaveBeenCalledWith({ memberId: "m2", status: "RESOLVED" });
  });

  it("RF-MAN-34 (web): los botones salen de `allowedStatuses`; «En espera» dice qué se espera", async () => {
    const server = fakeServer({ "GET /maintenance/issues/s1": () => Response.json(issue({ allowedStatuses: ["WAITING", "DISCARDED", "NUEVO"] })), "POST /maintenance/issues/s1/status": () => Response.json(issue({ status: "WAITING" })) });
    await renderWithApp(detail(), { fetch: server.fetch });
    expect(within(await screen.findByTestId("issue-actions")).getAllByRole("button").map((node) => node.textContent)).toEqual(["Poner en espera", "Descartar"]);
    await userEvent.click(screen.getByTestId("issue-to-WAITING"));
    await fill("¿Qué se espera?", "La pieza");
    await userEvent.click((await screen.findAllByRole("button", { name: "Poner en espera", hidden: true })).at(-1) as HTMLElement);
    await waitFor(() => expect(server.writes).toEqual([["POST /maintenance/issues/s1/status", { status: "WAITING", waitingFor: "La pieza" }]]));
  });

  it("RF-MAN-36 (web): resolver envía fecha, notas y el trabajo con quien lo hizo; sin marcarlo, solo la incidencia", async () => {
    const server = fakeServer({
      "GET /maintenance/issues/s1": () => Response.json(issue({ contactId: "c1", contact: PLUMBER })),
      "GET /contacts/c1": () => Response.json(PLUMBER),
      "GET /contacts": () => page([PLUMBER]),
      "POST /maintenance/issues/s1/resolve": () => Response.json({ issue: issue({ status: "RESOLVED" }), intervention: null }),
    });
    await renderWithApp(detail(), { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("issue-to-RESOLVED"));
    const dialog = within(await screen.findByTestId("resolve-issue"));
    fireEvent.change(dialog.getByLabelText("Cómo se arregló"), { target: { value: "Junta nueva" } });
    const confirm = () => screen.getAllByRole("button", { name: "Resolver", hidden: true }).at(-1) as HTMLElement;
    await userEvent.click(confirm());
    await waitFor(() => expect(server.writes[0]).toEqual(["POST /maintenance/issues/s1/resolve", { resolvedOn: TODAY, resolution: "Junta nueva", intervention: { performedOn: TODAY, performedByMemberId: null, contactId: "c1", notes: "Junta nueva" } }]));
    await waitFor(() => expect(screen.queryByTestId("resolve-issue")).toBeNull());
    await userEvent.click(screen.getByTestId("issue-to-RESOLVED"));
    await userEvent.click(await screen.findByTestId("resolve-with-work"));
    await userEvent.click(confirm());
    await waitFor(() => expect(server.writes[1]?.[1]).toEqual({ resolvedOn: TODAY }));
  });

  it("RF-MAN-34 (web): si otra persona la cambió antes, lo dice y vuelve a leerla", async () => {
    const server = fakeServer({ "GET /maintenance/issues/s1": () => Response.json(issue()), "POST /maintenance/issues/s1/status": () => conflict("INVALID_ISSUE_TRANSITION") });
    await renderWithApp(detail(), { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("issue-to-IN_PROGRESS"));
    await screen.findByTestId("maintenance-error");
    await waitFor(() => expect(server.reads.filter((read) => read === "GET /maintenance/issues/s1")).toHaveLength(2));
  });

  it("RF-MAN-35 (web): fijar la visita envía el instante; el contacto se puede llamar y lleva a su historial", async () => {
    const server = fakeServer({ "GET /maintenance/issues/s1": () => Response.json(issue({ contactId: "c1", contact: PLUMBER })), "GET /contacts": () => page([PLUMBER]), "PATCH /maintenance/issues/s1": () => Response.json(issue({ appointmentAt: "2027-07-01T07:30:00.000Z" })) });
    await renderWithApp(detail(), { fetch: server.fetch });
    expect((await screen.findByRole("link", { name: /Llamar a Fontanería Ruiz/ })).getAttribute("href")).toMatch(/^tel:/);
    expect(screen.getByTestId("contact-history-link").getAttribute("href")).toBe("/h/h1/maintenance/contacts/c1");
    await userEvent.click(screen.getByTestId("issue-appointment-edit"));
    await fill("Día de la visita", "2027-07-01");
    await fill("Hora", "09:30");
    await userEvent.click(await button("Guardar la visita"));
    await waitFor(() => expect(server.writes).toEqual([["PATCH /maintenance/issues/s1", { appointmentAt: "2027-07-01T07:30:00.000Z" }]]));
  });

  it("RF-MAN-34 (permisos, web): quien es LIMITED comenta la que no abrió, pero ni la cambia ni ve contratos", async () => {
    const comments = [{ id: "k1", issueId: "s1", authorMemberId: "m2", body: "Sigue igual", createdAt: "2026-12-02T10:00:00.000Z" }];
    const server = fakeServer({ "GET /maintenance/issues/s1": () => Response.json(issue({ canUpdate: false, allowedStatuses: [], comments })), "POST /maintenance/issues/s1/comments": () => Response.json(issue({ comments }), { status: 201 }) });
    const first = await renderWithApp(detail(LIMITED), { fetch: server.fetch });
    expect((await screen.findByTestId("issue-comment")).textContent).toContain("Sigue igual");
    for (const id of ["issue-actions", "issue-edit", "issue-remove", "issue-visit", "issue-appointment-edit"]) expect(screen.queryByTestId(id), id).toBeNull();
    await userEvent.type(screen.getByLabelText("Añadir un comentario"), "Hoy más");
    await userEvent.click(screen.getByTestId("issue-comment-send"));
    await waitFor(() => expect(server.writes).toEqual([["POST /maintenance/issues/s1/comments", { body: "Hoy más" }]]));
    first.unmount();
    // La suya, sí: la edita sin los campos de quien la gestiona.
    const own = fakeServer({ "GET /maintenance/issues/s1": () => Response.json(issue({ allowedStatuses: ["DISCARDED"] })), "GET /maintenance/issues": () => page([]) });
    const edit = await renderWithApp(<IssueEditPage household={LIMITED} issueId="s1" onDone={nothing} />, { fetch: own.fetch });
    expect(await screen.findByLabelText("Descripción")).toBeTruthy();
    for (const label of ["Responsable", "Presupuesto", "Día de la visita"]) expect(screen.queryByLabelText(label), label).toBeNull();
    edit.unmount();
    await renderWithApp(<IssueListPage household={LIMITED} search={{}} onSearch={nothing} />, { fetch: own.fetch });
    expect(await screen.findByRole("link", { name: "Incidencias" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Contratos" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Informe" })).toBeNull();
  });

  it("RF-MAN-38 (web): «Convertir en tarea» propone título, vivienda y elemento", async () => {
    const resolved = issue({ status: "RESOLVED", allowedStatuses: ["OPEN"], assetId: "a1", assetName: "Caldera" });
    const server = fakeServer({
      "GET /maintenance/issues/s1": () => Response.json(resolved),
      "GET /maintenance/assets/a1": () => Response.json(asset()),
      "GET /maintenance/assets": () => page([asset()]),
      "POST /maintenance/tasks": () => Response.json(task(), { status: 201 }),
    });
    const first = await renderWithApp(detail(), { fetch: server.fetch });
    expect((await screen.findByTestId("issue-to-task")).getAttribute("href")).toBe("/h/h1/maintenance/tasks/new?issueId=s1");
    expect(screen.getByTestId("issue-to-OPEN").textContent).toBe("Reabrir");
    first.unmount();
    await renderWithApp(<TaskNewPage household={household()} preset={{ issueId: "s1" }} onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(server.writes[0]?.[1]).toMatchObject({ title: "Gotea el grifo", propertyId: "p1", assetId: "a1", dueDate: addToPlainDate(TODAY, { months: 12 }), recurrence: { unit: "YEAR", every: 1 } }));
  });

  it("RF-MAN-36 (b) (web): «Registrar visita» crea el trabajo de la incidencia, sin pedir vivienda ni elemento", async () => {
    const server = fakeServer({ "GET /maintenance/issues/s1": () => Response.json(issue()), "POST /maintenance/interventions": () => Response.json(intervention(), { status: 201 }) });
    await renderWithApp(<InterventionNewPage household={household()} preset={{ issueId: "s1" }} onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(server.writes[0]?.[1]).toMatchObject({ issueId: "s1", title: "Gotea el grifo", performedOn: TODAY }));
    expect(server.writes[0]?.[1]).not.toHaveProperty("propertyId");
    expect(screen.queryByLabelText("Elemento")).toBeNull();
  });

  it("RF-MAN-36 (b) (web): si la incidencia no carga, no se ofrece guardar la visita (quedaría suelta); al reintentar, sí", async () => {
    let failing = true;
    const server = fakeServer({
      "GET /maintenance/issues/s1": () => (failing ? Response.json({ code: "INTERNAL_SERVER_ERROR", message: "Fallo" }, { status: 500 }) : Response.json(issue())),
      "POST /maintenance/interventions": () => Response.json(intervention(), { status: 201 }),
    });
    await renderWithApp(<InterventionNewPage household={household()} preset={{ issueId: "s1" }} onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await waitFor(() => expect(server.reads).toContain("GET /maintenance/issues/s1"));
    const retry = await button(/Reintentar/);
    expect(screen.queryByRole("button", { name: "Guardar", hidden: true })).toBeNull();
    expect(screen.queryByTestId("intervention-form")).toBeNull();
    failing = false;
    await userEvent.click(retry);
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(server.writes).toEqual([["POST /maintenance/interventions", expect.objectContaining({ issueId: "s1" })]]));
  });
});

describe("contratos", () => {
  const detail = (home = household()) => <ContractDetailPage household={home} contractId="k1" onRemoved={nothing} />;

  it("RF-MAN-46 (e) (web): los que vencen pronto, primero; los de baja solo si se piden", async () => {
    const server = fakeServer({ "GET /maintenance/contracts": () => page([contract({ id: "k2", name: "Seguro", expiresSoon: true, renewalDate: daysFromToday(20), cancelBy: daysFromToday(5) }), contract()]) });
    const first = await renderWithApp(<ContractListPage household={household()} search={{}} onSearch={nothing} />, { fetch: server.fetch });
    expect((await screen.findByTestId("contracts-soon")).textContent).toMatch(/Seguro.*Vence pronto.*Puedes cancelarlo hasta el/);
    expect(screen.getByTestId("contracts-active").textContent).toContain("Luz");
    expect(server.reads.some((read) => read.startsWith("GET /maintenance/contracts") && read.includes("status=ACTIVE"))).toBe(true);
    first.unmount();
    await renderWithApp(<ContractListPage household={household()} search={{ ended: true }} onSearch={nothing} />, { fetch: server.fetch });
    await waitFor(() => expect(server.reads.some((read) => read.includes("status=ALL"))).toBe(true));
  });

  it("RF-MAN-45 (web): los campos cambian con el tipo y se envían en su unidad", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ "POST /maintenance/contracts": () => Response.json(contract(), { status: 201 }) });
    await renderWithApp(<ContractNewPage household={household()} preset={{}} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await userEvent.type(await screen.findByLabelText("Nombre"), "Luz");
    await userEvent.type(screen.getByLabelText("Potencia contratada (kW)"), "4,6");
    expect(screen.queryByLabelText("Teléfono de asistencia")).toBeNull();
    await userEvent.type(screen.getByLabelText("Importe"), "45,20");
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("k1"));
    expect(server.writes[0]?.[1]).toMatchObject({ kind: "ELECTRICITY", name: "Luz", propertyId: "p1", amountCents: 4_520, details: { contractedPowerW: 4_600 } });
    await userEvent.selectOptions(screen.getByLabelText("Tipo"), "HOME_INSURANCE");
    expect(screen.getByLabelText("Teléfono de asistencia")).toBeTruthy();
    expect(screen.queryByLabelText("CUPS")).toBeNull();
  });

  it("RF-MAN-45 (d) (web): al cambiar a un tipo que no cubre elementos, el elemento elegido no se envía", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({
      "GET /maintenance/assets": () => page([asset()]),
      "POST /maintenance/contracts": () => Response.json(contract(), { status: 201 }),
    });
    await renderWithApp(<ContractNewPage household={household()} preset={{}} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await userEvent.selectOptions(await screen.findByLabelText("Tipo"), "SERVICE_CONTRACT");
    const covered = await screen.findByLabelText("Elemento");
    await waitFor(() => expect(within(covered).queryByRole("option", { name: /^Caldera/ })).toBeTruthy());
    await userEvent.selectOptions(covered, "a1");
    await userEvent.selectOptions(screen.getByLabelText("Tipo"), "HOME_INSURANCE");
    expect(screen.queryByLabelText("Elemento")).toBeNull();
    await userEvent.type(screen.getByLabelText("Nombre"), "Seguro");
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("k1"));
    expect(server.writes[0]?.[1]).toMatchObject({ kind: "HOME_INSURANCE", name: "Seguro" });
    expect(server.writes[0]?.[1]).not.toHaveProperty("coveredAssetId", "a1");
  });

  it("RF-MAN-46 (c) (web): si otra persona ya lo renovó, lo explica y propone desde la fecha nueva", async () => {
    const before = daysFromToday(10);
    const after = addToPlainDate(before, { months: 12 });
    let renewed = false;
    const server = fakeServer({
      "GET /maintenance/contracts/k1": () => Response.json(contract({ renewalDate: renewed ? after : before })),
      "GET /maintenance/contracts/k1/bills": () => page([]),
      "POST /maintenance/contracts/k1/renew": () => {
        renewed = true;
        return conflict("CONTRACT_RENEWAL_CHANGED");
      },
    });
    await renderWithApp(detail(), { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("contract-renew"));
    const field = () => screen.getByLabelText<HTMLInputElement>("Nueva fecha de renovación");
    expect(field().value).toBe(after);
    await userEvent.click(screen.getAllByRole("button", { name: "Renovar", hidden: true }).at(-1) as HTMLElement);
    // El importe no ha cambiado: no se envía.
    await waitFor(() => expect(server.writes).toEqual([["POST /maintenance/contracts/k1/renew", { currentRenewalDate: before, newRenewalDate: after }]]));
    await waitFor(() => expect(field().value).toBe(addToPlainDate(after, { months: 12 })));
    expect(within(screen.getByTestId("renew-contract")).getByTestId("maintenance-error")).toBeTruthy();
  });

  it("RF-MAN-46 (d) (web): dar de baja pide la fecha; uno de baja se reabre y no se renueva", async () => {
    let ended = false;
    const read = () => Response.json(ended ? contract({ status: "ENDED", endedOn: TODAY }) : contract());
    const server = fakeServer({
      "GET /maintenance/contracts/k1": read,
      "GET /maintenance/contracts/k1/bills": () => page([]),
      "POST /maintenance/contracts/k1/end": () => {
        ended = true;
        return read();
      },
      "POST /maintenance/contracts/k1/reopen": () => Response.json(contract()),
    });
    await renderWithApp(detail(), { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("contract-end"));
    await userEvent.click(screen.getAllByRole("button", { name: "Dar de baja", hidden: true }).at(-1) as HTMLElement);
    await userEvent.click(await screen.findByTestId("contract-reopen"));
    expect(server.writes[0]).toEqual(["POST /maintenance/contracts/k1/end", { endedOn: TODAY }]);
    await waitFor(() => expect(server.writes[1]?.[0]).toBe("POST /maintenance/contracts/k1/reopen"));
  });

  it("RF-MAN-47 (c) (web): «Añadir a Gastos» nace marcada, con el aviso del gasto recurrente, y se puede desmarcar", async () => {
    const server = fakeServer({
      "GET ": withExpenses,
      "GET /maintenance/contracts/k1": () => Response.json(contract()),
      "GET /maintenance/contracts/k1/bills": () => page([]),
      "POST /maintenance/contracts/k1/bills": () => Response.json(bill(), { status: 201 }),
    });
    await renderWithApp(detail(), { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("bill-new"));
    const toggle = await screen.findByTestId<HTMLInputElement>("cost-add-to-expenses");
    expect(toggle.checked).toBe(true);
    expect(screen.getByTestId("bill-duplicate-warning")).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/^Importe \(EUR\)/), "52,30");
    await userEvent.type(screen.getByLabelText("Consumo"), "245,5");
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(server.writes).toEqual([["POST /maintenance/contracts/k1/bills", { issuedOn: TODAY, amountCents: 5_230, paidByMemberId: "m1", createExpense: true, consumptionMilli: 245_500, consumptionUnit: "kWh" }]]));
    await waitFor(() => expect(screen.queryByTestId("bill-form")).toBeNull());

    // Desmarcada, va sin gasto.
    await userEvent.click(await screen.findByTestId("bill-new"));
    await userEvent.click(await screen.findByTestId("cost-add-to-expenses"));
    await userEvent.type(screen.getByLabelText(/^Importe \(EUR\)/), "10");
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(server.writes[1]).toEqual(["POST /maintenance/contracts/k1/bills", { issuedOn: TODAY, amountCents: 1_000, paidByMemberId: "m1", createExpense: false }]));
  });

  it("RF-MAN-47 (a) (web): borrar un recibo con gasto pregunta si se borra también", async () => {
    const deleted: unknown[] = [];
    const cost = { id: "x1", source: { moduleId: "maintenance", entityType: "contractBill", entityId: "b1" }, subject: null, amountCents: 5_230, currency: "EUR", date: "2026-11-05", description: "Luz", categoryHint: null, paidByMemberId: "m1", status: "LINKED", link: { href: "/h/h1/expenses/e1", editHref: null, settled: false, splitSummary: null }, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" };
    const server = fakeServer({
      "GET /maintenance/contracts/k1": () => Response.json(contract({ billCount: 1 })),
      "GET /maintenance/contracts/k1/bills": () => page([bill()]),
      "GET /maintenance/bills/b1": () => Response.json({ ...bill(), cost }),
      "DELETE /maintenance/bills/b1": (url, body) => {
        deleted.push(url.searchParams.get("deleteExpense") ?? (body as { deleteExpense?: boolean } | null)?.deleteExpense);
        return new Response(null, { status: 204 });
      },
    });
    await renderWithApp(detail(), { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("bill-toggle"));
    await userEvent.click(await screen.findByTestId("bill-remove"));
    await userEvent.click(await screen.findByLabelText(/^Borrar también su gasto/));
    // El de confirmar va detrás del que abre el diálogo.
    await userEvent.click(within(screen.getByTestId("bill-panel")).getAllByRole("button", { name: "Borrar", hidden: true }).at(-1) as HTMLElement);
    await waitFor(() => expect(deleted.map(String)).toEqual(["false"]));
  });

  it("RF-MAN-47 (b) (web): coste y consumo por año en dos gráficas con texto alternativo, la tabla al lado y sin estilos en línea", async () => {
    const byYear = [{ year: 2026, totalCents: 62_000, consumptionMilli: 2_900_000, consumptionUnit: "kWh" }, { year: 2025, totalCents: 58_050, consumptionMilli: null, consumptionUnit: null }];
    const server = fakeServer({ "GET /maintenance/contracts/k1": () => Response.json(contract({ byYear })), "GET /maintenance/contracts/k1/bills": () => page([]) });
    const { container } = await renderWithApp(detail(), { fetch: server.fetch });
    const chart = await screen.findByRole("img", { name: "Coste de los recibos por año" });
    expect([...chart.querySelectorAll("[data-year]")].map((bar) => bar.getAttribute("data-year"))).toEqual(["2025", "2026"]);
    expect(screen.getByTestId("chart-consumption").querySelectorAll("[data-year]")).toHaveLength(1);
    expect(screen.getByTestId("contract-years").textContent).toMatch(/2026620,00\s€2900 kWh|2026620,00\s€2\.900 kWh/);
    expect(container.querySelector("[style]")).toBeNull();
  });

  it("RF-MAN-46 (permisos, web): sin ver importes no hay importe, gráfica ni alta de recibos", async () => {
    const server = fakeServer({ "GET /maintenance/contracts/k1": () => Response.json(contract({ amountCents: null, byYear: null })), "GET /maintenance/contracts/k1/bills": () => page([bill({ amountCents: null })]) });
    await renderWithApp(detail(without("maintenance.intervention.readCosts")), { fetch: server.fetch });
    expect((await screen.findByTestId("bill-item")).textContent).not.toContain("€");
    expect(screen.queryByTestId("bill-new")).toBeNull();
    expect(screen.queryByTestId("contract-years")).toBeNull();
  });

  it("RF-MAN-47 (enlace, web): el gasto de un recibo lleva a la ficha de su contrato", async () => {
    const onContract = vi.fn();
    const server = fakeServer({ "GET /maintenance/bills/b1": () => Response.json(bill()) });
    await renderWithApp(<BillRedirectPage household={household()} billId="b1" onContract={onContract} />, { fetch: server.fetch });
    await waitFor(() => expect(onContract).toHaveBeenCalledWith("k1"));
  });
});

describe("informe, historiales, inicio y widget", () => {
  const REPORT = { currency: "EUR", rows: [{ key: "a1", label: "=Caldera", interventionsCents: 8_550, billsCents: 0, allocatedCents: 1_200, totalCents: 9_750 }, { key: null, label: "Sin elemento", interventionsCents: 0, billsCents: 5_230, totalCents: 5_230 }], totalCents: 14_980 };

  it("RF-MAN-42, RF-NUC-174 (web): agrupa por lo pedido y exporta a CSV lo que se ve", async () => {
    const create = vi.fn((_blob: Blob) => "blob:x");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: nothing }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(nothing);
    const server = fakeServer({ "GET /maintenance/reports/costs": () => Response.json(REPORT) });
    await renderWithApp(<CostReportPage household={household()} search={{ from: "2026-01-01" }} onSearch={nothing} />, { fetch: server.fetch });
    expect((await screen.findByTestId("report-total")).textContent).toContain("149,80");
    expect(server.reads.some((read) => read.startsWith("GET /maintenance/reports/costs") && read.includes("groupBy=asset") && read.includes("from=2026-01-01"))).toBe(true);
    await userEvent.click(screen.getByTestId("report-csv"));
    const bytes = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(create.mock.calls[0]?.[0] as Blob);
    });
    // Un servidor anterior no manda lo imputado: cuenta como cero.
    expect(bytes).toContain("Sin elemento;0,00;52,30;0,00;52,30");
    expect(within(screen.getByTestId("report-table")).getByRole("columnheader", { name: "Gastos imputados" })).toBeTruthy();
    expect(bytes).toContain("'=Caldera;85,50;0,00;12,00;97,50\r\n");
    expect(click).toHaveBeenCalledOnce();
    click.mockRestore();
    vi.unstubAllGlobals();
  });

  it("RF-MAN-42 (fechas, web): un intervalo al revés se dice y no se pide", async () => {
    const server = fakeServer();
    await renderWithApp(<CostReportPage household={household()} search={{ from: "2026-02-01", to: "2026-01-01" }} onSearch={nothing} />, { fetch: server.fetch });
    await screen.findByRole("alert");
    expect(server.reads.some((read) => read.includes("/reports/"))).toBe(false);
  });

  it("RF-MAN-44 (web): trabajos, incidencias, contratos y total con el contacto", async () => {
    const server = fakeServer({
      "GET /maintenance/contacts/c1/history": () =>
        page([{ type: "intervention", date: "2026-05-12", intervention: intervention(), issue: null }, { type: "issue", date: "2026-05-10", intervention: null, issue: issue() }], { contact: PLUMBER, contracts: [contract()], totalPaidCents: 8_550, currency: "EUR" }),
    });
    await renderWithApp(<ContactHistoryPage household={household()} contactId="c1" />, { fetch: server.fetch });
    expect((await screen.findByTestId("contact-total")).textContent).toContain("85,50");
    expect(screen.getByTestId("intervention-item").textContent).toContain("Cambio de grifo");
    expect(screen.getByTestId("issue-item").textContent).toContain("Gotea el grifo");
    expect(screen.getByTestId("contact-contracts").textContent).toContain("Luz");
  });

  it("RF-MAN-40 (b) (web): el historial de un elemento mezcla trabajos e incidencias", async () => {
    const server = fakeServer({
      "GET /maintenance/assets/a1": () => Response.json(asset()),
      "GET /maintenance/assets/a1/history": () => page([{ type: "issue", date: "2026-05-13", intervention: null, issue: issue() }, { type: "intervention", date: "2026-05-12", intervention: intervention(), issue: null }]),
    });
    await renderWithApp(<AssetDetailPage household={household()} registry={webRegistry} assetId="a1" tab="history" onTab={nothing} onOpen={nothing} onRemoved={nothing} />, { fetch: server.fetch });
    expect(await screen.findByTestId("issue-item")).toBeTruthy();
    expect(screen.getByTestId("intervention-item")).toBeTruthy();
    expect(screen.getByTestId("asset-issue-new").getAttribute("href")).toBe("/h/h1/maintenance/issues/new?assetId=a1");
  });

  it("RF-NUC-174: la ficha de una vivienda enseña sus gastos imputados, solo a quien puede ver los costes", async () => {
    const costs = vi.fn(() =>
      page(
        [{ id: "c1", source: { moduleId: "expenses", entityType: "expense", entityId: "e1" }, subject: { moduleId: "maintenance", entityType: "property", entityId: "p1" }, amountCents: 1_200, currency: "EUR", date: "2026-05-12", description: "Derrama", categoryHint: null, paidByMemberId: "m2", status: "LINKED", link: null, createdAt: "", updatedAt: "" }],
        { summary: { count: 1, totalCents: 1_200, linkableCount: 0 } },
      ),
    );
    const server = fakeServer({ "GET /maintenance/properties/p1": () => Response.json(property()), "GET /costs": costs });
    const view = (home = household()) => <PropertyDetailPage household={home} registry={webRegistry} propertyId="p1" onRemoved={nothing} />;
    const first = await renderWithApp(view(), { fetch: server.fetch });
    expect((await screen.findByTestId("allocated-cost")).textContent).toContain("Derrama");
    expect(server.reads.some((read) => read.includes("/costs?") && read.includes("subjectType=property") && read.includes("sourceModule=expenses"))).toBe(true);
    first.unmount();
    costs.mockClear();
    await renderWithApp(view(without("maintenance.intervention.readCosts")), { fetch: server.fetch });
    await screen.findByRole("heading", { name: /Casa/ });
    expect(costs).not.toHaveBeenCalled();
  });

  it("RF-NUC-174: el Resumen de un elemento enseña sus gastos imputados, solo a quien puede ver los costes", async () => {
    const costs = vi.fn(() =>
      page(
        [{ id: "c1", source: { moduleId: "expenses", entityType: "expense", entityId: "e1" }, subject: { moduleId: "maintenance", entityType: "asset", entityId: "a1" }, amountCents: 1_200, currency: "EUR", date: "2026-05-12", description: "Junta", categoryHint: null, paidByMemberId: "m2", status: "LINKED", link: null, createdAt: "", updatedAt: "" }],
        { summary: { count: 1, totalCents: 1_200, linkableCount: 0 } },
      ),
    );
    const server = fakeServer({ "GET /maintenance/assets/a1": () => Response.json(asset()), "GET /costs": costs });
    const view = (home = household()) => <AssetDetailPage household={home} registry={webRegistry} assetId="a1" tab="summary" onTab={nothing} onOpen={nothing} onRemoved={nothing} />;
    const first = await renderWithApp(view(), { fetch: server.fetch });
    expect((await screen.findByTestId("allocated-cost")).textContent).toContain("Junta");
    first.unmount();
    costs.mockClear();
    await renderWithApp(view(without("maintenance.intervention.readCosts")), { fetch: server.fetch });
    await screen.findByRole("heading", { name: "Caldera" });
    expect(screen.queryByTestId("allocated-costs")).toBeNull();
    expect(costs).not.toHaveBeenCalled();
  });

  it("RF-MAN-49 (a) (web): el inicio enseña incidencias y contratos que vencen; sin permiso (null), nada", async () => {
    const data = overview({ openIssues: { items: [issue()], total: 3, bySeverity: [{ severity: "NORMAL", count: 3 }] }, expiringContracts: { items: [contract({ expiresSoon: true })], total: 1 } });
    const first = await renderWithApp(<MaintenanceHomePage household={household()} search={{}} onSearch={nothing} />, { fetch: fakeServer({ "GET /maintenance/overview": () => Response.json(data) }).fetch });
    expect((await screen.findByTestId("home-issues")).textContent).toContain("Incidencias abiertas (3)");
    expect(screen.getByTestId("home-contracts").textContent).toContain("Luz");
    expect(screen.queryByTestId("maintenance-all-done")).toBeNull();
    first.unmount();
    await renderWithApp(<MaintenanceHomePage household={LIMITED} search={{}} onSearch={nothing} />, { fetch: fakeServer({ "GET /maintenance/overview": () => Response.json(overview({ openIssues: null, expiringContracts: null })) }).fetch });
    expect(await screen.findByTestId("maintenance-all-done")).toBeTruthy();
    expect(screen.queryByTestId("home-contracts")).toBeNull();
  });

  it("RF-MAN-50 (web): el widget cuenta las abiertas por gravedad y lleva a cada una", async () => {
    const data = overview({ openIssues: { items: [], total: 3, bySeverity: [{ severity: "LOW", count: 1 }, { severity: "URGENT", count: 2 }, { severity: "HIGH", count: 0 }] } });
    await renderWithApp(<OpenIssuesWidget householdId="h1" widgetId="maintenance.openIssues" title="Incidencias abiertas" />, { fetch: fakeServer({ "GET /maintenance/overview": () => Response.json(data) }).fetch });
    const links = within(await screen.findByTestId("widget-open-issues")).getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["Urgente2", "/h/h1/maintenance/issues?severity=URGENT"], ["Leve1", "/h/h1/maintenance/issues?severity=LOW"]]);
  });
});
