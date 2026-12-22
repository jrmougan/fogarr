import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/testing/render";
import { carePlan, conflict, contact, created, daysFromToday, fakeServer, household, householdDetail, page, pet, settings, TODAY, visit, visitCost, without } from "../testing/fixtures";
import { SavedNotice } from "./pet-detail-page";
import { VisitNewPage, VisitPage } from "./visit-pages";

// Visitas al veterinario, con los hooks y los textos de verdad.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const nothing = () => undefined;
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string | RegExp) => userEvent.click(await button(name));
const click = async (testId: string) => userEvent.click(await screen.findByTestId(testId));
const fill = async (label: string | RegExp, value: string) => fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const formError = async () => (await screen.findByTestId("pets-form-error")).textContent;
const withExpenses = { "GET ": () => Response.json(householdDetail(household(), { expenses: true })) };
const scheduled = (overrides = {}) => visit({ status: "SCHEDULED", visitDate: TODAY, ...overrides });
const show = (view = household(), handlers: { onSaved?: () => void; onClose?: () => void } = {}) => <VisitPage household={view} visitId="vi1" onSaved={handlers.onSaved ?? nothing} onClose={handlers.onClose ?? nothing} />;
beforeEach(() => window.localStorage.clear());

describe("visitas", () => {
  it("RF-MAS-50 (web): programar pide el día, propone el veterinario habitual y no ofrece coste ni diagnóstico", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ "GET /pets/pets/p1": () => Response.json(pet({ primaryVetContactId: "c1", primaryVetContact: contact() })), "POST /pets/visits": () => created(scheduled()) });
    await renderWithApp(<VisitNewPage household={household()} search={{}} onSaved={onSaved} onCancel={nothing} />, { fetch: server.fetch });
    await screen.findByTestId("visit-form");
    expect(screen.queryByTestId("pets-cost-toggle")).toBeNull();
    expect(screen.queryByLabelText(/Diagnóstico/)).toBeNull();
    await press("Guardar");
    expect(await formError()).toContain("día de la cita");
    await fill("Fecha", daysFromToday(3));
    await fill("Hora", "10:30");
    await press("Guardar");
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(server.writes).toEqual([["POST /pets/visits", { petId: "p1", status: "SCHEDULED", visitDate: daysFromToday(3), startTime: "10:30", reason: "CHECKUP", contactId: "c1" }]]);
  });

  it("RF-MAS-52 y RF-MAS-110 (web): una hecha lleva su coste con «Añadir a Gastos» marcado, y solo la factura va con el gasto", async () => {
    const server = fakeServer({ ...withExpenses, "POST /pets/visits": () => created(visit()) });
    await renderWithApp(<VisitNewPage household={household()} search={{ pet: "p1", done: true }} onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await screen.findByTestId("visit-form");
    expect(screen.getByText(/Es lo único que pasa a Gastos/)).toBeTruthy();
    expect(screen.getByText(/no pasan a Gastos/)).toBeTruthy();
    await click("pets-cost-toggle");
    await waitFor(() => expect((screen.getByTestId("cost-add-to-expenses") as HTMLInputElement).checked).toBe(true));
    await press("Guardar");
    expect(await formError()).toBeTruthy();
    await fill(/^Importe/, "60");
    await fill(/Diagnóstico/, "Todo bien");
    await fill(/Peso en la consulta/, "7,25");
    await press("Guardar");
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0]?.[1]).toMatchObject({ status: "COMPLETED", visitDate: TODAY, diagnosis: "Todo bien", weightGrams: 7_250, cost: { amountCents: 6_000, date: TODAY, paidByMemberId: "m1", createExpense: true } });
  });

  it("RF-MAS-110 (web): los ajustes pueden dejar «Añadir a Gastos» sin marcar; sin ver importes no se ofrece coste", async () => {
    const server = fakeServer({ ...withExpenses, "GET /pets/settings": () => Response.json(settings({ createExpenseByDefault: false })) });
    const first = await renderWithApp(<VisitNewPage household={household()} search={{ pet: "p1", done: true }} onSaved={nothing} onCancel={nothing} />, { fetch: server.fetch });
    await click("pets-cost-toggle");
    expect(((await screen.findByTestId("cost-add-to-expenses")) as HTMLInputElement).checked).toBe(false);
    first.unmount();
    await renderWithApp(<VisitNewPage household={without("pets.cost.read")} search={{ pet: "p1", done: true }} onSaved={nothing} onCancel={nothing} />, { fetch: fakeServer().fetch });
    await screen.findByTestId("visit-form");
    expect(screen.queryByTestId("pets-cost-toggle")).toBeNull();
  });

  it("RF-MAS-50 y RF-MAS-51 (web): dar por hecha una cita envía solo lo nuevo y cumple su pauta de revisión", async () => {
    const onSaved = vi.fn();
    const server = fakeServer({ "GET /pets/visits/vi1": () => Response.json(scheduled({ contactId: "c1", contact: contact() })), "GET /pets/care-plans": () => page([carePlan({ id: "rev", kind: "CHECKUP", name: "Revisión A" })]), "POST /pets/visits/vi1/complete": () => Response.json(visit()) });
    await renderWithApp(show(household(), { onSaved }), { fetch: server.fetch });
    await click("visit-complete");
    await fill(/Diagnóstico/, "Todo bien");
    expect((await screen.findByTestId("next-due")).textContent).toMatch(/^Próxima: /);
    await press("Dar por hecha");
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(server.writes).toEqual([["POST /pets/visits/vi1/complete", { diagnosis: "Todo bien", carePlanId: "rev" }]]);
  });

  it("RF-MAS-50 (cancelar en la web): pide confirmación, y si otra persona se adelantó lo dice", async () => {
    let attempts = 0;
    const onClose = vi.fn();
    const server = fakeServer({ "GET /pets/visits/vi1": () => Response.json(scheduled()), "POST /pets/visits/vi1/cancel": () => (++attempts === 1 ? conflict("PET_VISIT_ALREADY_COMPLETED", undefined, 422) : Response.json(scheduled({ status: "CANCELLED" }))) });
    await renderWithApp(show(household(), { onClose }), { fetch: server.fetch });
    await click("visit-cancel");
    const dialog = (await screen.findByText("¿Cancelar esta visita?")).closest("dialog") as HTMLElement;
    const confirm = () => fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar la visita", hidden: true }));
    confirm();
    expect((await within(dialog).findByTestId("pets-error")).textContent).toBe("PET_VISIT_ALREADY_COMPLETED");
    confirm();
    await waitFor(() => expect(onClose).toHaveBeenCalledWith("p1"));
  });

  it("RF-MAS-51 (web): enseña lo que se registró en ella y deja añadir más; el seguimiento se programa desde aquí", async () => {
    const followUpDate = daysFromToday(10);
    const server = fakeServer({ "GET /pets/visits/vi1": () => Response.json(visit({ followUpDate, records: [{ kind: "VACCINATION", id: "va1", title: "Vacuna A", date: "2026-11-10", path: "/pets/p1?tab=health&record=va1" }] })) });
    await renderWithApp(show(), { fetch: server.fetch });
    expect((await screen.findByTestId("visit-records")).textContent).toContain("Vacuna A");
    expect(screen.getByTestId("visit-add-vaccination").getAttribute("href")).toBe("/h/h1/pets/p1/vaccinations/new?visit=vi1");
    expect(screen.getByTestId("visit-follow-up").getAttribute("href")).toContain(`date=${followUpDate}`);
  });

  it("RF-MAS-115 (web): al borrar una visita con gasto pregunta también por él", async () => {
    const onClose = vi.fn();
    let removed: unknown;
    const linked = visitCost({ status: "LINKED", link: { moduleId: "expenses", entityType: "expense", entityId: "e1", href: "/h/h1/expenses/e1", editHref: null, splitSummary: "A partes iguales", documentCount: 2 } as never });
    const server = fakeServer({ "GET /pets/visits/vi1": () => Response.json(visit({ cost: linked, documentCount: 1 })), "DELETE /pets/visits/vi1": (_url, body) => ((removed = body), Response.json({ ok: true })) });
    await renderWithApp(show(household(), { onClose }), { fetch: server.fetch });
    expect((await screen.findByTestId("cost-badge")).dataset.status).toBe("LINKED");
    await click("record-remove");
    const dialog = (await screen.findByText("¿Borrar esta visita?")).closest("dialog") as HTMLElement;
    // Los documentos que se van: los suyos siempre; los del gasto, solo si se borra.
    expect(within(dialog).getByTestId("record-documents-warning").textContent).toContain("1 documento");
    expect(within(dialog).getByTestId("expense-documents-warning").textContent).toContain("2 documentos");
    fireEvent.click(within(dialog).getByRole("checkbox", { hidden: true }));
    expect(within(dialog).queryByTestId("expense-documents-warning")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Borrar", hidden: true }));
    await waitFor(() => expect(onClose).toHaveBeenCalledWith("p1"));
    expect(removed).toEqual({ deleteExpense: false });
  });

  it("de vuelta en la ficha dice que se ha guardado y por qué el coste no llegó a Gastos", async () => {
    await renderWithApp(<SavedNotice reason="NO_PERMISSION" />, { fetch: fakeServer().fetch });
    expect((await screen.findByTestId("pets-saved")).textContent).toMatch(/^Guardado\. ./);
  });
});
