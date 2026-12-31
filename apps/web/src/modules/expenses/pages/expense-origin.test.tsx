import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { makeDescriptor } from "@fogarr/core/testing";
import type { Expense, ExpenseOrigin, ExpenseSearch } from "@fogarr/module-expenses/domain/types";
import { defineWebRegistry, type HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { ExpenseDetailPage } from "./expense-detail-page";
import { ExpensesHomePage } from "./expenses-home-page";

// Gastos que nacen de un coste de otro módulo: procedencia en el detalle y filtro por origen.

const H = "h1";
const BASE = `/api/v1/households/${H}`;
const household: HouseholdView = {
  id: H,
  name: "Casa",
  type: "PERSONAL",
  status: "ACTIVE",
  timezone: "Europe/Madrid",
  icon: null,
  member: { id: "m-ana", displayName: "Ana", role: "OWNER" },
  modules: ["expenses", "vehicles", "lists"],
  permissions: ["expenses.expense.update", "expenses.expense.delete", "expenses.expense.updateOwn", "expenses.expense.deleteOwn"],
};

const noMessages = { es: async () => ({ default: {} }), gl: async () => ({ default: {} }), en: async () => ({ default: {} }) };
const manifest = (id: "vehicles" | "pets" | "lists", costs: boolean) => ({
  descriptor: makeDescriptor(id, costs ? { costs: { readPermission: `${id}.item.read` } } : {}),
  widgets: {},
  messages: noMessages,
});
// Vehículos (activo) y Mascotas (inactivo) originan costes; Listas, no.
const registry = defineWebRegistry([manifest("lists", false), manifest("pets", true), manifest("vehicles", true)]);

function expense(origin: ExpenseOrigin | null): Expense {
  return {
    id: "e1",
    description: "Repostaje",
    amountCents: 4200,
    currency: "EUR",
    date: "2026-12-01",
    categoryId: "cat",
    paidByMemberId: "m-ana",
    splitStrategy: "EQUAL",
    splits: [{ memberId: "m-ana", amountCents: 4200, inputValue: null }],
    createdByMemberId: "m-ana",
    notes: null,
    tags: [],
    splitSummary: "Todo para 1",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    origin,
  } as Expense;
}

function fakeServer(origin: ExpenseOrigin | null = null, documentCount?: number, extra: Partial<Expense> = {}) {
  const lists: URLSearchParams[] = [];
  const module = (id: string, name: string, enabled: boolean) => ({ id, name, enabled, allowed: true, icon: "Box", version: 1 });
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === `${BASE}/expenses/expenses/e1`) return Response.json({ ...expense(origin), ...(documentCount === undefined ? {} : { documentCount }), ...extra });
    if (url.pathname === `${BASE}/expenses/expenses`) {
      lists.push(url.searchParams);
      return Response.json({ items: [expense(origin)], nextCursor: null, summary: { count: 1, totalCents: 4200 } });
    }
    if (url.pathname === BASE) {
      return Response.json({
        id: H,
        name: "Casa",
        type: "PERSONAL",
        status: "ACTIVE",
        timezone: "Europe/Madrid",
        currency: "EUR",
        locale: "es",
        icon: null,
        member: household.member,
        modules: [module("expenses", "Gastos", true), module("vehicles", "Vehículos", true), module("pets", "Mascotas", false), module("lists", "Listas", true)],
        permissions: household.permissions,
      });
    }
    return Response.json({ items: [], nextCursor: null });
  };
  return { fetch, lists };
}

/** Las páginas llevan `<Link>`: se montan en un enrutador de verdad con una única ruta. */
function inRouter(page: () => React.ReactElement) {
  const router = createRouter({ routeTree: createRootRoute({ component: page }), history: createMemoryHistory({ initialEntries: ["/"] }) });
  return { router, ui: <RouterProvider router={router as never} /> };
}

async function detail(origin: ExpenseOrigin | null, documentCount?: number, extra: Partial<Expense> = {}) {
  const { router, ui } = inRouter(() => <ExpenseDetailPage household={household} registry={registry} expenseId="e1" onRemoved={() => undefined} />);
  const view = await renderWithApp(ui, { fetch: fakeServer(origin, documentCount, extra).fetch });
  await screen.findByTestId("expense-detail");
  return { router, view };
}

async function home(search: ExpenseSearch, view: HouseholdView = household, usedRegistry = registry) {
  const server = fakeServer();
  const searches: ExpenseSearch[] = [];
  const { ui } = inRouter(() => <ExpensesHomePage household={view} registry={usedRegistry} search={search} onSearch={(next) => searches.push(next)} />);
  const rendered = await renderWithApp(ui, { fetch: server.fetch });
  await screen.findByText("Repostaje");
  return { ...server, searches, rendered };
}

const ORIGIN = { moduleId: "vehicles", entityType: "refuel", entityId: "r1" };

describe("procedencia en el detalle del gasto", () => {
  it("RF-GAS-57 CA1: «Viene de» enlaza a la entidad de origen con su título, y avisa de que el coste cambia con el gasto", async () => {
    const { router } = await detail({ ...ORIGIN, title: "Repostaje · León", subtitle: "1234ABC", href: "/h/h1/vehicles/go/refuel/r1" });
    const origin = screen.getByTestId("expense-origin");
    expect(origin.textContent).toBe("Repostaje · León · 1234ABC");
    expect(screen.getByText("Viene de")).toBeDefined();
    expect(screen.getByTestId("expense-origin-note")).toBeDefined();
    await userEvent.click(screen.getByTestId("expense-delete"));
    expect(screen.getByTestId("expense-origin-delete-note")).toBeDefined();
    const link = within(origin).getByRole("link", { name: "Repostaje · León" });
    expect(link.getAttribute("href")).toBe("/h/h1/vehicles/go/refuel/r1");
    await userEvent.click(link);
    expect(router.history.location.pathname).toBe("/h/h1/vehicles/go/refuel/r1");
  });

  it("RF-GAS-57 CA1: si el servidor no resuelve la entidad, el nombre del módulo, sin enlace (también si está desactivado)", async () => {
    await detail({ moduleId: "pets", entityType: "pet", entityId: "p1" });
    await waitFor(() => expect(screen.getByTestId("expense-origin").textContent).toBe("Mascotas"));
    expect(within(screen.getByTestId("expense-origin")).queryByRole("link")).toBeNull();
  });

  it("RF-GAS-57 CA1: un gasto registrado en Gastos no enseña procedencia", async () => {
    await detail(null);
    expect(screen.queryByTestId("expense-origin")).toBeNull();
    expect(screen.queryByTestId("expense-origin-note")).toBeNull();
  });

  it("RF-GAS-05 CA7 (web): antes de borrarlo dice cuántos documentos se irán con él; sin ninguno, nada", async () => {
    const { view } = await detail(null, 1);
    await userEvent.click(screen.getByTestId("expense-delete"));
    expect(screen.getByTestId("expense-documents-warning").textContent).toBe("El gasto tiene 1 documento en el archivador, que se borrará con él");
    view.unmount();
    await detail(null, 0);
    await userEvent.click(screen.getByTestId("expense-delete"));
    expect(screen.queryByTestId("expense-documents-warning")).toBeNull();
  });
});

describe("datos de la compra en el detalle del gasto", () => {
  it("RF-GAS-06 CA4, RF-GAS-01 CA9 (web): enseña solo los datos que hay y enlaza el gasto que parece el mismo ticket", async () => {
    const { view } = await detail(null, 0, { purchase: { merchantName: "Súper Ejemplo", merchantAddress: null, merchantTaxId: null, receiptNumber: "42-1", purchaseTime: null }, possibleDuplicateId: "e2" });
    expect(within(screen.getByTestId("expense-purchase")).getAllByRole("definition", { hidden: true }).map((item) => item.textContent)).toEqual(["Súper Ejemplo", "42-1"]);
    expect(within(screen.getByTestId("expense-duplicate")).getByRole("link", { name: "Ver el otro gasto" }).getAttribute("href")).toBe("/h/h1/expenses/e2");
    view.unmount();
    await detail(null, 0, { purchase: null, possibleDuplicateId: null });
    expect(screen.queryByTestId("expense-purchase")).toBeNull();
    expect(screen.queryByTestId("expense-duplicate")).toBeNull();
  });
});

describe("filtro por módulo de origen", () => {
  it("RF-GAS-07: «Vinculado a» ofrece solo los módulos activos con costes y lo elegido va al filtro", async () => {
    const { searches, lists } = await home({});
    const select = screen.getByLabelText("Vinculado a");
    await waitFor(() => expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual(["Cualquiera", "Vehículos"]));
    expect(lists[0]?.has("originModule")).toBe(false);
    await userEvent.selectOptions(select, "Vehículos");
    expect(searches).toEqual([{ origin: "vehicles" }]);
  });

  it("RF-GAS-07: el filtro puesto se envía al servidor y se puede quitar", async () => {
    const { searches, lists } = await home({ origin: "vehicles" });
    expect(lists[0]?.get("originModule")).toBe("vehicles");
    await userEvent.click(screen.getByRole("button", { name: "Quitar filtros" }));
    expect(searches).toEqual([{}]);
  });

  it("RF-GAS-07: sin módulos que originen costes no hay desplegable, salvo que el filtro ya esté puesto", async () => {
    const onlyLists = { ...household, modules: ["expenses", "lists"] };
    const first = await home({}, onlyLists);
    expect(screen.queryByLabelText("Vinculado a")).toBeNull();
    first.rendered.unmount();
    await home({ origin: "pets" }, onlyLists);
    await waitFor(() => expect(screen.getByRole("option", { name: "Mascotas" })).toBeDefined());
    expect((screen.getByLabelText("Vinculado a") as HTMLSelectElement).value).toBe("pets");
  });
});
