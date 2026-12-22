import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/testing/render";
import { asset, chore, conflict, daysFromToday, fakeServer, household, intervention, overview, page, property, task, template, TODAY, without } from "../testing/fixtures";
import { MaintenancePendingWidget } from "../widgets/pending-widget";
import { AssetDetailPage } from "./asset-detail-page";
import { AssetNewPage } from "./asset-form-page";
import { ChoreListPage } from "./chore-list-page";
import { HistoryPage } from "./history-page";
import { InterventionPage } from "./intervention-pages";
import { MaintenanceHomePage } from "./maintenance-home-page";
import { TaskDetailPage } from "./task-detail-page";
import { TaskListPage } from "./task-list-page";
import { webRegistry } from "@/modules/registry";

// Pantallas con los componentes, los hooks compartidos y los textos de verdad, sobre un servidor
// falso. jsdom no implementa `showModal`: lo de dentro de un diálogo se busca con `hidden`.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const nothing = () => undefined;
const button = (name: string | RegExp) => screen.findByRole("button", { name, hidden: true });
beforeEach(() => window.localStorage.clear());

describe("tareas", () => {
  const list = (home = household()) => <TaskListPage household={home} search={{}} onSearch={nothing} />;

  it("RF-MAN-20 (web): «Hecha» completa la ocurrencia vista sin preguntar y ofrece añadir detalles", async () => {
    const server = fakeServer({
      "GET /maintenance/tasks": () => page([task()]),
      "POST /maintenance/tasks/t1/complete": () => Response.json({ intervention: intervention({ id: "i9" }), task: task({ occurrenceSeq: 5, nextDueDate: "2027-03-01" }) }),
    });
    await renderWithApp(list(), { fetch: server.fetch });
    await userEvent.click(await button("Marcar como hecha: Limpiar filtros"));
    await waitFor(() => expect(screen.getByTestId("task-status").textContent).toContain("«Limpiar filtros», hecha. La próxima, el"));
    // Sin fecha: «hoy» lo pone el servidor, en la zona del hogar.
    expect(server.writes).toEqual([["POST /maintenance/tasks/t1/complete", { occurrenceSeq: 4 }]]);
    expect(screen.getByTestId("task-add-details").getAttribute("href")).toBe("/h/h1/maintenance/interventions/i9?edit=true");
  });

  it("RF-MAN-22 (web): con pasos se abre la hoja; los marcados van con la tarea y los demás no la impiden", async () => {
    const withSteps = task({ hasChecklist: true, checklist: [{ id: "s1", text: "Cerrar la llave" }, { id: "s2", text: "Purgar" }] });
    const server = fakeServer({
      "GET /maintenance/tasks": () => page([withSteps]),
      "GET /maintenance/tasks/t1": () => Response.json(withSteps),
      "POST /maintenance/tasks/t1/complete": () => Response.json({ intervention: intervention(), task: withSteps }),
    });
    await renderWithApp(list(), { fetch: server.fetch });
    await userEvent.click(await button(/^Marcar como hecha: /));
    await userEvent.click(await screen.findByLabelText("Purgar"));
    await userEvent.click(await button("Marcar como hecha"));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0]?.[1]).toEqual({ occurrenceSeq: 4, performedOn: TODAY, performedByMemberId: "m1", checklistDone: ["s2"] });
  });

  it("RF-MAN-20 (f) (web): si otra persona la cerró antes, dice quién y cuándo y vuelve a leer", async () => {
    const server = fakeServer({
      "GET /maintenance/tasks": () => page([task()]),
      "POST /maintenance/tasks/t1/complete": () => conflict("OCCURRENCE_ALREADY_CLOSED", { outcome: "COMPLETED", interventionId: "i1", performedOn: "2026-05-12", performedByMemberId: "m2" }),
    });
    await renderWithApp(list(), { fetch: server.fetch });
    await userEvent.click(await button(/^Marcar como hecha: /));
    await waitFor(() => expect(screen.getByTestId("task-status").textContent).toMatch(/^Bea ya hizo «Limpiar filtros» el 12 may/));
    expect(screen.queryByTestId("maintenance-error")).toBeNull();
    await waitFor(() => expect(server.reads.filter((read) => read.startsWith("GET /maintenance/tasks"))).toHaveLength(2));
  });

  it("RF-MAN-26 (b): «Mías» pide las mías y las que no tienen asignado", async () => {
    const server = fakeServer();
    await renderWithApp(<TaskListPage household={household()} search={{ view: "mine" }} onSearch={nothing} />, { fetch: server.fetch });
    await waitFor(() => expect(server.reads.some((read) => read.includes("assigneeMemberId=me"))).toBe(true));
  });

  it("RF-MAN-21 (web): saltar pide confirmación y envía el motivo; posponer, la nueva fecha", async () => {
    const server = fakeServer({
      "GET /maintenance/tasks/t1": () => Response.json(task()),
      "POST /maintenance/tasks/t1/skip": () => Response.json(task({ occurrenceSeq: 5 })),
      "POST /maintenance/tasks/t1/reschedule": () => Response.json(task()),
    });
    await renderWithApp(<TaskDetailPage household={household()} taskId="t1" onRemoved={nothing} />, { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("task-skip"));
    // Sin `showModal`, jsdom no da el foco a un campo del diálogo: se cambia su valor.
    fireEvent.change(await screen.findByLabelText("Motivo (opcional)"), { target: { value: "De viaje" } });
    await userEvent.click(await button("Saltar"));
    await waitFor(() => expect(server.writes).toEqual([["POST /maintenance/tasks/t1/skip", { occurrenceSeq: 4, reason: "De viaje" }]]));
    await userEvent.click(await screen.findByTestId("task-reschedule"));
    await userEvent.click(await button("Cambiar fecha"));
    await waitFor(() => expect(server.writes[1]).toEqual(["POST /maintenance/tasks/t1/reschedule", { dueDate: TODAY }]));
  });

  it("RF-MAN-59 (c) (web): los consumibles solo se añaden tras confirmarlos, a la lista elegida", async () => {
    const server = fakeServer({
      "GET /maintenance/tasks/t1": () => Response.json(task({ supplies: ["Filtro", "Sal"], hasSupplies: true })),
      "GET /list-proposals": () => Response.json({ available: true, canDecide: true, items: [], targets: [{ listId: "l1", name: "Compra", isDefault: true }] }),
      "POST /maintenance/tasks/t1/supplies/add-to-list": () => Response.json({ items: [{ text: "Filtro", href: null }] }),
    });
    await renderWithApp(<TaskDetailPage household={household()} taskId="t1" onRemoved={nothing} />, { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("task-supplies-add"));
    expect(server.writes).toEqual([]);
    const dialog = within(await screen.findByTestId("supplies-dialog"));
    await userEvent.click(dialog.getByLabelText("Sal"));
    await userEvent.click(await button("Añadir"));
    await waitFor(() => expect(server.writes[0]?.[1]).toEqual({ items: [{ text: "Filtro", listId: "l1" }] }));
    expect(await screen.findByText(/1 cosa añadida a/)).toBeTruthy();
  });

  it("RF-MAN-20 (permisos, web): sin poder completarla o con el hogar archivado no hay botón", async () => {
    const server = fakeServer({ "GET /maintenance/tasks": () => page([task({ canComplete: false }), task({ id: "t2", title: "Otra" })]) });
    const { unmount } = await renderWithApp(list(), { fetch: server.fetch });
    expect(await screen.findAllByTestId("task-item")).toHaveLength(2);
    expect(screen.getAllByTestId("task-done")).toHaveLength(1);
    unmount();
    await renderWithApp(list(household({ status: "ARCHIVED" })), { fetch: server.fetch });
    await screen.findAllByTestId("task-item");
    expect(screen.queryByTestId("task-done")).toBeNull();
    expect(screen.queryByTestId("maintenance-add")).toBeNull();
  });
});

describe("inventario", () => {
  it("RF-MAN-05 y RF-MAN-24 (web): alta rápida y, después, las plantillas sugeridas sin marcar, con su primera fecha", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({
      "POST /maintenance/assets": () => Response.json(asset(), { status: 201 }),
      "GET /maintenance/templates": (url) => page(url.searchParams.get("assetCategoryKey") === "boiler" ? [template()] : []),
      "POST /maintenance/tasks": () => Response.json(task(), { status: 201 }),
    });
    await renderWithApp(<AssetNewPage household={household()} preset={{}} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await userEvent.type(await screen.findByLabelText("Nombre"), "Caldera");
    expect(screen.getByLabelText<HTMLSelectElement>("Categoría").value).toBe("boiler");
    await userEvent.click(await button("Guardar"));
    const suggestion = await screen.findByLabelText<HTMLInputElement>(/Revisión de la caldera/);
    expect(suggestion.checked).toBe(false);
    await userEvent.click(suggestion);
    expect(screen.getByLabelText<HTMLInputElement>("Primera fecha de «Revisión de la caldera»").value).toBe("2027-10-01");
    await userEvent.click(await button("Programar 1 tarea"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("a1"));
    expect(server.writes).toEqual([
      ["POST /maintenance/assets", expect.objectContaining({ name: "Caldera", categoryKey: "boiler", propertyId: "p1" })],
      ["POST /maintenance/tasks", { propertyId: "p1", assetId: "a1", templateKey: "boilerService", dueDate: "2027-10-01" }],
    ]);
  });

  it("RF-MAN-24 (web): sin plantillas que sugerir, va directo a la ficha", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ "POST /maintenance/assets": () => Response.json(asset({ categoryKey: "other" }), { status: 201 }), "GET /maintenance/templates": () => page([]) });
    await renderWithApp(<AssetNewPage household={household()} preset={{}} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await userEvent.type(await screen.findByLabelText("Nombre"), "Cosa");
    await userEvent.click(await button("Guardar"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("a1"));
    expect(screen.queryByTestId("template-suggestions")).toBeNull();
  });

  const detail = (home = household()) => <AssetDetailPage household={home} registry={webRegistry} assetId="a1" tab="summary" onTab={nothing} onOpen={nothing} onRemoved={nothing} />;

  it("RF-MAN-12 (a) (web): con historial no se ofrece borrar, sí retirar", async () => {
    const server = fakeServer({ "GET /maintenance/assets/a1": () => Response.json(asset({ hasHistory: true })) });
    await renderWithApp(detail(), { fetch: server.fetch });
    expect(await screen.findByTestId("asset-retire")).toBeTruthy();
    expect(screen.queryByTestId("asset-remove")).toBeNull();
  });

  it("RF-MAN-14 (web): la insignia dice el estado de la garantía, y uno retirado se puede volver a usar", async () => {
    const server = fakeServer({
      "GET /maintenance/assets/a1": () => Response.json(asset({ status: "RETIRED", retiredOn: "2026-05-12", warranty: { status: "EXPIRED", endDate: "2026-05-01" } })),
      "PATCH /maintenance/assets/a1": () => Response.json(asset()),
    });
    await renderWithApp(detail(), { fetch: server.fetch });
    expect((await screen.findByTestId("warranty-badge")).textContent).toMatch(/^Garantía vencida el/);
    await userEvent.click(screen.getByTestId("asset-restore"));
    await waitFor(() => expect(server.writes).toEqual([["PATCH /maintenance/assets/a1", { status: "IN_USE" }]]));
  });
});

describe("historial y trabajos", () => {
  it("RF-MAN-40 (web): enseña el total del filtro; oculto (`null`), ni total ni importes", async () => {
    const show = async (total: number | null, costCents: number | null) => {
      const server = fakeServer({ "GET /maintenance/interventions": () => page([intervention({ costCents })], { totalCostCents: total, currency: "EUR" }) });
      const view = await renderWithApp(<HistoryPage household={household()} search={{}} onSearch={nothing} />, { fetch: server.fetch });
      await screen.findByTestId("intervention-item");
      const text = view.container.textContent ?? "";
      view.unmount();
      return text;
    };
    expect(await show(12_345, 5_000)).toMatch(/Total: 123,45\s€/);
    expect(await show(null, null)).not.toContain("€");
  });

  it("RF-MAN-41 (d) (web): al borrar un trabajo con gasto se elige si se borra también", async () => {
    const cost = { id: "k1", source: { moduleId: "maintenance", entityType: "intervention", entityId: "i1" }, subject: { moduleId: "maintenance", entityType: "intervention", entityId: "i1" }, amountCents: 8_000, currency: "EUR", date: "2026-05-12", description: "x", categoryHint: null, paidByMemberId: "m1", status: "LINKED", link: { href: "/h/h1/expenses/e1", editHref: null, settled: false, splitSummary: "A medias", documentCount: 2 }, createdAt: "2026-05-12T10:00:00.000Z", updatedAt: "2026-05-12T10:00:00.000Z" };
    const onRemoved = vi.fn();
    const server = fakeServer({
      "GET /maintenance/interventions/i1": () => Response.json(intervention({ costCents: 8_000 }) && { ...intervention({ costCents: 8_000 }), cost }),
      "DELETE /maintenance/interventions/i1": () => Response.json({ id: "i1", deleted: true }),
    });
    await renderWithApp(<InterventionPage household={household()} interventionId="i1" editing={false} onEditing={nothing} onRemoved={onRemoved} />, { fetch: server.fetch });
    expect((await screen.findByTestId("cost-badge")).textContent).toContain("Ver gasto");
    await userEvent.click(screen.getByTestId("intervention-remove"));
    // Con el gasto se irían sus documentos (RF-GAS-05 CA7); si se conserva, no.
    expect((await screen.findByTestId("expense-documents-warning")).textContent).toContain("2 documentos");
    await userEvent.click(await screen.findByLabelText(/Borrar también su gasto/));
    expect(screen.queryByTestId("expense-documents-warning")).toBeNull();
    const [, confirm] = await screen.findAllByRole("button", { name: "Borrar", hidden: true });
    await userEvent.click(confirm as HTMLElement);
    await waitFor(() => expect(onRemoved).toHaveBeenCalled());
    expect(server.writes[0]?.[0]).toBe("DELETE /maintenance/interventions/i1");
  });

  it("RF-MAN-41 (permisos, web): sin poder ver importes, la edición no ofrece el coste", async () => {
    const server = fakeServer({ "GET /maintenance/interventions/i1": () => Response.json(intervention()) });
    await renderWithApp(<InterventionPage household={without("maintenance.intervention.readCosts")} interventionId="i1" editing onEditing={nothing} onRemoved={nothing} />, { fetch: server.fetch });
    await screen.findByTestId("intervention-form");
    expect(screen.queryByTestId("maintenance-cost-toggle")).toBeNull();
  });
});

describe("inicio, tareas del hogar y widget", () => {
  const home = (server: ReturnType<typeof fakeServer>) => renderWithApp(<MaintenanceHomePage household={household()} search={{}} onSearch={nothing} />, { fetch: server.fetch });

  it("RF-MAN-49 (web): los bloques con algo que hacer, con «Ver todo»; los vacíos no se pintan", async () => {
    const server = fakeServer({
      "GET /maintenance/overview": () =>
        Response.json(overview({ overdueTasks: { items: [task({ nextDueDate: daysFromToday(-3), overdue: true })], total: 7 }, chores: { items: [chore("Sacar la basura")], total: 1 }, expiringWarranties: { items: [{ id: "w1", assetId: "a1", assetName: "Nevera", endDate: daysFromToday(9) }], total: 1 } })),
    });
    await home(server);
    const overdue = within(await screen.findByTestId("home-overdue"));
    expect(overdue.getByRole("heading").textContent).toBe("Vencidas (7)");
    expect(overdue.getByText("Ver todo").getAttribute("href")).toBe("/h/h1/maintenance/tasks");
    expect(screen.getByTestId("home-chores").textContent).toContain("Sacar la basura");
    expect(screen.getByRole("link", { name: "Nevera" }).getAttribute("href")).toBe("/h/h1/maintenance/assets/a1");
    expect(screen.queryByTestId("home-upcoming")).toBeNull();
    expect(screen.queryByTestId("maintenance-property")).toBeNull();
  });

  it("RF-MAN-49 (b) (web): con todo al día lo dice; sin nada apuntado, propone los primeros pasos", async () => {
    const first = await home(fakeServer({ "GET /maintenance/overview": () => Response.json(overview()) }));
    expect(await screen.findByTestId("maintenance-all-done")).toBeTruthy();
    first.unmount();
    await home(fakeServer({ "GET /maintenance/overview": () => Response.json(overview({ counts: { properties: 1, assets: 0, tasks: 0 } })) }));
    expect(within(await screen.findByTestId("maintenance-steps")).getAllByRole("listitem")).toHaveLength(4);
    expect(screen.queryByTestId("maintenance-all-done")).toBeNull();
  });

  it("RF-MAN-02 (b) (web): con dos viviendas activas aparece el selector y filtra; la elección se recuerda", async () => {
    const onSearch = vi.fn();
    const server = fakeServer({ "GET /maintenance/properties": () => page([property(), property({ id: "p2", name: "Playa", isDefault: false })]), "GET /maintenance/overview": () => Response.json(overview()) });
    await renderWithApp(<MaintenanceHomePage household={household()} search={{}} onSearch={onSearch} />, { fetch: server.fetch });
    await userEvent.selectOptions(await screen.findByLabelText("Vivienda"), "Playa");
    expect(onSearch).toHaveBeenCalledWith({ propertyId: "p2" });
    await waitFor(() => expect(server.reads).toContain("GET /maintenance/overview?propertyId=p2"));
  });

  it("RF-MAN-63 (a) (web): una tarea del hogar se marca con el recordatorio del núcleo y se vuelve a leer", async () => {
    const server = fakeServer({
      "GET /maintenance/chores": () => page([chore("Sacar la basura")]),
      "POST /reminders/rem1/complete": () => Response.json({ reminder: { ...chore("Sacar la basura").reminder, status: "DONE" }, next: null }),
    });
    await renderWithApp(<ChoreListPage household={household()} />, { fetch: server.fetch });
    await userEvent.click(await screen.findByTestId("reminder-done"));
    await waitFor(() => expect(server.writes.map(([key]) => key)).toEqual(["POST /reminders/rem1/complete"]));
    await waitFor(() => expect(server.reads.filter((read) => read === "GET /maintenance/chores")).toHaveLength(2));
  });

  it("RF-MAN-61 (permisos) (web): sin `maintenance.chore.manage` no se ofrece crearla, pero sí marcarla", async () => {
    const server = fakeServer({ "GET /maintenance/chores": () => page([chore("Sacar la basura")]) });
    await renderWithApp(<ChoreListPage household={without("maintenance.chore.manage")} />, { fetch: server.fetch });
    expect(await screen.findByTestId("reminder-done")).toBeTruthy();
    expect(screen.queryByTestId("chore-new")).toBeNull();
  });

  it("RF-MAN-50 (web): el widget pide las vencidas y las de 7 días, y se completan desde él", async () => {
    const detail = { ...household(), currency: "EUR", modules: [{ id: "maintenance", enabled: true }] };
    const server = fakeServer({
      "GET ": () => Response.json(detail),
      "GET /maintenance/tasks": () => page([task()]),
      "POST /maintenance/tasks/t1/complete": () => Response.json({ intervention: intervention(), task: task({ occurrenceSeq: 5 }) }),
    });
    await renderWithApp(<MaintenancePendingWidget householdId="h1" widgetId="maintenance.pending" title="Tareas pendientes" />, { fetch: server.fetch });
    await userEvent.click(await button("Marcar como hecha: Limpiar filtros"));
    await waitFor(() => expect(server.writes).toEqual([["POST /maintenance/tasks/t1/complete", { occurrenceSeq: 4 }]]));
    expect(server.reads.some((read) => read.includes(`dueBefore=${daysFromToday(7)}`))).toBe(true);
  });
});
