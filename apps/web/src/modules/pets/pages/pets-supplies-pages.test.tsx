import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { CareTab } from "../components/care-tab";
import { conflict, contact, created, daysFromToday, fakeServer, household, householdDetail, limited, page, pet, TODAY, visitCost } from "../testing/fixtures";
import { diet, proposal, purchase, supply, targets } from "../testing/supply-fixtures";
import { SuppliesPage } from "./supplies-page";
import { parseSuppliesSearch, type SuppliesSearch } from "./supplies-search";

// Suministros, compras, «Añadir a la lista» y dieta, con los hooks y los textos de verdad.

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const click = async (testId: string) => userEvent.click(await screen.findByTestId(testId));
const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole("button", { name }));
const fill = async (label: string | RegExp, value: string) => fireEvent.change(await screen.findByLabelText(label), { target: { value } });
const formError = async () => (await screen.findByTestId("pets-form-error")).textContent;
const inDialog = (name: string) => fireEvent.click(within(screen.getByTestId("restock-dialog").closest("dialog") as HTMLElement).getByRole("button", { name, hidden: true }));

/** La URL, en un estado: guardar lleva al suministro guardado. */
function Screen({ view = household(), initial = {} }: { view?: HouseholdView; initial?: SuppliesSearch }) {
  const [search, setSearch] = useState(initial);
  return <SuppliesPage household={view} search={search} onSearch={setSearch} />;
}
const withLists = (data: Record<string, unknown> = {}) => ({ "GET /list-proposals": () => page([], { targets, canDecide: true, ...data }) });
beforeEach(() => window.localStorage.clear());

describe("lista de suministros", () => {
  it("RF-MAS-91 (web): dice con palabras cuándo se acaba, de quién es y dónde se compra", async () => {
    const server = fakeServer({
      "GET /pets/supplies": () =>
        page([
          supply({ id: "s0", name: "Agotado", estimatedRunOutDate: daysFromToday(-2), restockOn: daysFromToday(-9) }),
          supply({ estimatedRunOutDate: daysFromToday(20), restockOn: daysFromToday(13), shopContactId: "c1", shopContact: contact({ name: "Tienda A" }) }),
          supply({ id: "s2", name: "Bolsas", petId: null, petName: null, restockMode: "MANUAL", category: "HYGIENE" }),
        ]),
    });
    await renderWithApp(<Screen />, { fetch: server.fetch });
    const [gone, food, bags] = await screen.findAllByTestId("supply");
    expect(gone?.textContent).toContain("Se acabó el ");
    expect(gone?.textContent).toContain("Toca comprarlo");
    expect(food?.textContent).toMatch(/Se acaba el .*12 kg · 400 g al día.*Tienda A/);
    expect(within(food as HTMLElement).queryByTestId("supply-due")).toBeNull();
    expect(bags?.textContent).toMatch(/Higiene · Todas las mascotas.*Sin fecha: no avisa/);
  });

  it("RF-MAS-91 (enlace, web): el del aviso sale arriba una sola vez, con sus compras; si ya no existe, se dice", async () => {
    const server = fakeServer({ "GET /pets/supplies": () => page([supply({ id: "s2", name: "Otro" }), supply()]), "GET /pets/supplies/s1": () => Response.json(supply()), "GET /pets/supply-purchases": () => page([purchase()]) });
    const first = await renderWithApp(<Screen initial={{ supply: "s1" }} />, { fetch: server.fetch });
    await screen.findByTestId("purchase-row");
    await waitFor(() => expect(screen.getAllByTestId("supply").map((row) => [row.dataset["supply"], row.dataset["highlighted"]])).toEqual([["Pienso A", "true"], ["Otro", "false"]]));
    first.unmount();
    await renderWithApp(<Screen initial={{ supply: "zz" }} />, { fetch: fakeServer().fetch });
    expect((await screen.findByTestId("pets-missing")).textContent).toContain("ya no existe");
    expect(parseSuppliesSearch({ supply: "s1", add: "1", pet: 3 })).toEqual({ supply: "s1", add: true });
  });

  it("RF-MAS-91 y RF-MAS-93 (permisos, web): quien solo consulta no compra, ni edita, ni añade a la lista", async () => {
    const server = fakeServer({ ...withLists(), "GET /pets/supplies": () => page([supply({ canUpdate: false, canDelete: false, pendingProposalId: "lp1" })]) });
    await renderWithApp(<Screen view={limited()} />, { fetch: server.fetch });
    expect((await screen.findByTestId("supply-proposal")).textContent).toContain("falta que alguien lo confirme");
    for (const testId of ["supply-new", "supply-purchase", "supply-edit", "supply-add-to-list"]) expect(screen.queryByTestId(testId)).toBeNull();
    expect(server.reads.some((read) => read.startsWith("GET /list-proposals"))).toBe(false);
  });
});

describe("alta y edición", () => {
  it("RF-MAS-91 (b, web): cada modo pide solo sus datos y la previsión se calcula al escribir", async () => {
    const server = fakeServer({ "POST /pets/supplies": () => created(supply()), "GET /pets/supplies/s1": () => Response.json(supply()) });
    await renderWithApp(<Screen initial={{ add: true }} />, { fetch: server.fetch });
    await screen.findByTestId("supply-form");
    expect([...(screen.getByLabelText("Tipo") as HTMLSelectElement).options].map((option) => option.text)).toEqual(["Alimento", "Antiparasitario", "Higiene", "Premios", "Otro", "Arena"]);
    await press("Guardar");
    expect(await formError()).toBe("Escribe un nombre");
    await fill("Nombre", "Pienso A");
    await fill("Un envase trae", "12");
    expect(screen.queryByTestId("supply-preview")).toBeNull();
    await fill("Gramos al día", "400");
    expect(screen.getByTestId("supply-preview").textContent).toContain("Un envase dura 30 días");
    await fill("Cómo se calcula", "FIXED_INTERVAL");
    expect(screen.queryByLabelText("Un envase trae")).toBeNull();
    expect(screen.getByLabelText("Cada cuántos días se compra")).toBeTruthy();
    await fill("Cómo se calcula", "MANUAL");
    expect(screen.queryByLabelText("Cada cuántos días se compra")).toBeNull();
    expect(screen.queryByLabelText(/Avisar con antelación/)).toBeNull();
    await fill("Cómo se calcula", "ESTIMATED");
    await fill("Precio habitual", "45,50");
    await press("Guardar");
    await screen.findByTestId("pets-saved");
    expect(server.writes).toEqual([["POST /pets/supplies", { petId: "p1", name: "Pienso A", category: "FOOD", restockMode: "ESTIMATED", packageQuantity: 12_000, packageUnit: "GRAM", dailyConsumption: 400, leadDays: 7, usualPriceCents: 4_550 }]]);
  });

  it("RF-MAS-115 (suministro entero, web): al borrarlo, los gastos de sus compras se conservan salvo que se marque", async () => {
    const server = fakeServer({ "GET /pets/supplies": () => page([supply({ lastPurchasedOn: TODAY })]), "DELETE /pets/supplies/s1": () => Response.json({ id: "s1", deleted: true }) });
    await renderWithApp(<Screen />, { fetch: server.fetch });
    await click("supply-edit");
    await click("record-remove");
    const dialog = (await screen.findByText("¿Borrar «Pienso A»?")).closest("dialog") as HTMLElement;
    expect((within(dialog).getByRole("checkbox", { hidden: true }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Borrar", hidden: true }));
    await screen.findByTestId("supplies-page");
    expect(server.writes).toEqual([["DELETE /pets/supplies/s1", { deleteExpense: false }]]);
  });
});

describe("compras", () => {
  const withExpenses = { "GET ": () => Response.json(householdDetail(household(), { expenses: true })) };

  it("RF-MAS-92 y RF-MAS-111 (web): «Comprado» propone hoy, un envase y el precio habitual, y enseña la nueva fecha", async () => {
    const row = supply({ usualPriceCents: 4_550, lastPurchasedOn: daysFromToday(-20), estimatedRunOutDate: daysFromToday(10) });
    const server = fakeServer({ ...withExpenses, "GET /pets/supplies": () => page([row]), "GET /pets/supplies/s1": () => Response.json(row), "POST /pets/supply-purchases": () => created(purchase({ cost: visitCost({ warning: { reason: "NO_PERMISSION" } } as never) })) });
    await renderWithApp(<Screen />, { fetch: server.fetch });
    await click("supply-purchase");
    const before = (await screen.findByTestId("purchase-run-out")).textContent;
    await waitFor(() => expect((screen.getByLabelText(/^Importe/) as HTMLInputElement).value).toBe("45,50"));
    expect((screen.getByTestId("cost-add-to-expenses") as HTMLInputElement).checked).toBe(true);
    await fill("Envases", "2");
    expect((screen.getByLabelText(/^Importe/) as HTMLInputElement).value).toBe("91,00");
    expect(screen.getByTestId("purchase-run-out").textContent).not.toBe(before);
    await press("Guardar la compra");
    expect((await screen.findByTestId("pets-saved")).textContent).toMatch(/^Guardado\. ./);
    expect(server.writes).toEqual([["POST /pets/supply-purchases", { id: expect.any(String), supplyId: "s1", purchasedOn: TODAY, packages: 2, cost: { amountCents: 9_100, date: TODAY, paidByMemberId: "m1", createExpense: true } }]]);
  });

  it("RF-MAS-92 (a, web): el coste es opcional y una compra futura no se guarda", async () => {
    const server = fakeServer({ "GET /pets/supplies": () => page([supply()]), "GET /pets/supplies/s1": () => Response.json(supply()), "POST /pets/supply-purchases": () => created(purchase()) });
    await renderWithApp(<Screen />, { fetch: server.fetch });
    await click("supply-purchase");
    await fill("Fecha", daysFromToday(1));
    await press("Guardar la compra");
    expect(await formError()).toContain("fecha futura");
    await fill("Fecha", TODAY);
    await press("Guardar la compra");
    await screen.findByTestId("pets-saved");
    expect(server.writes).toEqual([["POST /pets/supply-purchases", { id: expect.any(String), supplyId: "s1", purchasedOn: TODAY, packages: 1 }]]);
  });

  it("RF-MAS-115 (web): al borrar una compra con gasto pregunta también por él", async () => {
    const linked = visitCost({ status: "LINKED", link: { moduleId: "expenses", entityType: "expense", entityId: "e1", href: "/h/h1/expenses/e1", editHref: null, splitSummary: "A partes iguales" } as never });
    const server = fakeServer({ "GET /pets/supplies": () => page([supply()]), "GET /pets/supply-purchases": () => page([purchase()]), "GET /pets/supply-purchases/sp1": () => Response.json(purchase({ cost: linked })), "DELETE /pets/supply-purchases/sp1": () => Response.json({ id: "sp1", deleted: true }) });
    await renderWithApp(<Screen />, { fetch: server.fetch });
    await click("supply-history");
    await userEvent.click(within(await screen.findByTestId("purchase-row")).getByRole("button"));
    await click("record-remove");
    const dialog = (await screen.findByText("¿Borrar esta compra?")).closest("dialog") as HTMLElement;
    fireEvent.click(within(dialog).getByRole("checkbox", { hidden: true }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Borrar", hidden: true }));
    await waitFor(() => expect(server.writes).toEqual([["DELETE /pets/supply-purchases/sp1", { deleteExpense: false }]]));
  });
});

describe("«Añadir a la lista»", () => {
  const requested = (proposalId = "lp1") => ({ "POST /pets/supplies/s1/request-restock": () => Response.json({ available: true, proposalId, created: true }) });
  const accepted = () => Response.json({ proposal: proposal({ status: "ACCEPTED" }), href: "/lists/l1" });
  const names = (server: ReturnType<typeof fakeServer>) => server.writes.map(([key]) => key);

  it("RF-MAS-93 (b, web): la confirmación llega rellena; cancelar no escribe nada y confirmar propone y acepta", async () => {
    const server = fakeServer({ ...withLists(), ...requested(), "GET /pets/supplies": () => page([supply()]), "POST /list-proposals/lp1/accept": accepted });
    await renderWithApp(<Screen />, { fetch: server.fetch });
    await click("supply-add-to-list");
    expect((screen.getByLabelText("Qué comprar") as HTMLInputElement).value).toBe("Pienso A");
    expect((screen.getByLabelText(/^Cantidad/) as HTMLInputElement).value).toBe("12 kg");
    expect((screen.getByLabelText("Lista") as HTMLSelectElement).value).toBe("l1");
    inDialog("Cancelar");
    await waitFor(() => expect(screen.queryByTestId("restock-dialog")).toBeNull());
    expect(server.writes).toEqual([]);
    await click("supply-add-to-list");
    await fill(/^Cantidad/, "2 sacos");
    await fill("Lista", "l2");
    inDialog("Añadir");
    await waitFor(() => expect(screen.getByTestId("supply-added").textContent).toBe("Añadido a Farmacia"));
    expect(names(server)).toEqual(["POST /pets/supplies/s1/request-restock", "POST /list-proposals/lp1/accept"]);
    expect(server.writes[1]?.[1]).toEqual({ listId: "l2", text: "Pienso A", quantity: "2 sacos" });
  });

  it("RF-MAS-93 (c, web): un reintento propio ya aplicado se da por bueno; si la decidió otra persona, se dice", async () => {
    let own = true;
    const server = fakeServer({ ...withLists(), ...requested(), "GET /pets/supplies": () => page([supply()]), "POST /list-proposals/lp1/accept": () => conflict("PROPOSAL_ALREADY_DECIDED", { status: "ACCEPTED", decidedByYou: own }) });
    await renderWithApp(<Screen />, { fetch: server.fetch });
    await click("supply-add-to-list");
    inDialog("Añadir");
    await waitFor(() => expect(screen.getByTestId("supply-added").textContent).toBe("Añadido a Compra"));
    own = false;
    await click("supply-add-to-list");
    inDialog("Añadir");
    expect((await screen.findByTestId("restock-notice")).textContent).toContain("Otra persona ya ha respondido");
    expect(screen.getByTestId("supply-added").textContent).toBe("");
  });

  it("RF-MAS-93 (c, web): si aceptar falla, el reintento va sobre la misma propuesta y cancelar la retira", async () => {
    let attempts = 0;
    const server = fakeServer({ ...withLists(), ...requested(), "GET /pets/supplies": () => page([supply()]), "POST /list-proposals/lp1/accept": () => (attempts++, conflict("ITEM_LIMIT_REACHED", undefined, 422)), "POST /list-proposals/lp1/dismiss": () => Response.json(proposal({ status: "DISMISSED" })) });
    await renderWithApp(<Screen />, { fetch: server.fetch });
    await click("supply-add-to-list");
    inDialog("Añadir");
    await screen.findByTestId("pets-error");
    inDialog("Añadir");
    await waitFor(() => expect(attempts).toBe(2));
    await waitFor(() => expect((within(screen.getByTestId("restock-dialog").closest("dialog") as HTMLElement).getByRole("button", { name: "Cancelar", hidden: true }) as HTMLButtonElement).disabled).toBe(false));
    inDialog("Cancelar");
    await waitFor(() => expect(names(server)).toEqual(["POST /pets/supplies/s1/request-restock", "POST /list-proposals/lp1/accept", "POST /list-proposals/lp1/accept", "POST /list-proposals/lp1/dismiss"]));
  });

  it("RF-MAS-93 (a, web): la pendiente se ve en su suministro y se confirma con lo suyo; si entre tanto se decidió, no se añade otra vez", async () => {
    const server = fakeServer({ ...withLists({ items: [proposal({ quantity: "1 saco" })] }), ...requested("lp2"), "GET /pets/supplies": () => page([supply({ pendingProposalId: "lp1" })]) });
    await renderWithApp(<Screen />, { fetch: server.fetch });
    await screen.findByTestId("supply-proposal");
    await click("supply-add-to-list");
    expect((screen.getByLabelText(/^Cantidad/) as HTMLInputElement).value).toBe("1 saco");
    inDialog("Añadir");
    await screen.findByTestId("restock-notice");
    expect(names(server)).toEqual(["POST /pets/supplies/s1/request-restock"]);
  });

  it("RF-MAS-93 (e, web): sin Listas activo no hay botón ni se pregunta por las listas", async () => {
    const server = fakeServer({ ...withLists(), "GET /pets/supplies": () => page([supply({ canRequestRestock: false })]) });
    await renderWithApp(<Screen />, { fetch: server.fetch });
    await screen.findByTestId("supply-purchase");
    expect(screen.queryByTestId("supply-add-to-list")).toBeNull();
    expect(server.reads.some((read) => read.startsWith("GET /list-proposals"))).toBe(false);
  });
});

describe("pestaña «Cuidados»", () => {
  it("RF-MAS-90 (web): enseña la dieta vigente y su historial, y cambiarla avisa de que cierra la actual", async () => {
    const server = fakeServer({ "GET /pets/diets": () => page([diet(), diet({ id: "d0", foodName: "Pienso viejo", startDate: "2026-01-01", endDate: "2026-10-31" })]), "POST /pets/diets": () => created(diet({ id: "d2" })) });
    await renderWithApp(<CareTab household={household()} pet={pet()} />, { fetch: server.fetch });
    expect((await screen.findByTestId("diet-current")).textContent).toMatch(/Pienso A.*400 g al día · 2 comidas.*08:00, 20:00/);
    expect(screen.getByTestId("diet-row").textContent).toContain("Pienso viejo");
    await click("diet-change");
    expect(screen.getByTestId("diet-closes").textContent).toContain("La dieta actual («Pienso A») terminará el ");
    await fill("Desde", "2026-11-01");
    await fill("Alimento", "Pienso B");
    await press("Guardar");
    expect(await formError()).toContain("Tiene que empezar después que la actual");
    await fill("Desde", TODAY);
    await fill("Gramos al día", "350");
    await press("Guardar");
    await screen.findByTestId("diet-current");
    expect(server.writes).toEqual([["POST /pets/diets", { petId: "p1", foodName: "Pienso B", foodType: "DRY", dailyAmountGrams: 350, startDate: TODAY }]]);
  });

  it("RF-MAS-90 y RF-MAS-91 (web): sus suministros enlazan a su pantalla; quien solo consulta no cambia la dieta", async () => {
    const server = fakeServer({ "GET /pets/diets": () => page([diet({ canUpdate: false, canDelete: false })]), "GET /pets/supplies": () => page([supply({ estimatedRunOutDate: daysFromToday(5) })]) });
    await renderWithApp(<CareTab household={limited()} pet={pet()} />, { fetch: server.fetch });
    const row = await screen.findByTestId("pet-supply");
    expect(row.textContent).toContain("Se acaba el ");
    expect(within(row).getByRole("link").getAttribute("href")).toBe("/h/h1/pets/supplies?supply=s1");
    await screen.findByTestId("diet-current");
    for (const testId of ["diet-change", "diet-edit", "pet-supply-new"]) expect(screen.queryByTestId(testId)).toBeNull();
  });
});
