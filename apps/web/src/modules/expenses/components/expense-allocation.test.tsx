import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Expense, ExpenseAllocation } from "@fogarr/module-expenses/domain/types";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { ExpenseDetailPage } from "../pages/expense-detail-page";

// «Imputar a» desde el detalle del gasto, con los hooks y el registro de verdad.

const BASE = "/api/v1/households/h1";
const BOILER = { moduleId: "maintenance", entityType: "asset", entityId: "a1" };
const FRIDGE = { ...BOILER, entityId: "a2" };
const ALLOCATED: ExpenseAllocation = { ...BOILER, title: "Caldera", subtitle: "Cocina", href: "/h/h1/maintenance/assets/a1" } as ExpenseAllocation;
const HOME = { moduleId: "maintenance", entityType: "property", entityId: "p1" };
const PERMISSIONS = ["expenses.expense.update", "expenses.expense.delete", "expenses.expense.updateOwn", "expenses.expense.deleteOwn", ...webRegistry.descriptors.flatMap((descriptor) => (descriptor.id === "maintenance" ? descriptor.permissions.map((permission) => permission.key) : []))];

interface Options {
  allocation?: ExpenseAllocation | null;
  origin?: Expense["origin"];
  status?: HouseholdView["status"];
  permissions?: string[];
  modules?: string[];
  targets?: (q: string) => Response;
  similar?: () => Response | Promise<Response>;
  write?: () => Response | Promise<Response>;
}

async function show(options: Options = {}) {
  const permissions = options.permissions ?? PERMISSIONS;
  const modules = options.modules ?? ["expenses", "maintenance"];
  const status = options.status ?? "ACTIVE";
  const state = { allocation: options.allocation ?? null };
  const writes: Array<[string, unknown]> = [];
  const household: HouseholdView = { id: "h1", name: "Casa", type: "HOME", status, timezone: "Europe/Madrid", icon: null, member: { id: "m1", displayName: "Ana", role: "OWNER" }, modules: modules as HouseholdView["modules"], permissions };
  const expense = () => ({
    id: "e1",
    description: "Junta",
    amountCents: 1_200,
    currency: "EUR",
    date: "2026-12-01",
    categoryId: "cat",
    paidByMemberId: "m1",
    splitStrategy: "EQUAL",
    splits: [{ memberId: "m1", amountCents: 1_200, inputValue: null }],
    createdByMemberId: "m1",
    notes: null,
    tags: [],
    splitSummary: "Todo para 1",
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    origin: options.origin ?? null,
    allocation: state.allocation,
  });
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname.replace(BASE, "");
    if (path === "/costs/targets") {
      const items = [
        { ref: BOILER, title: "Caldera", subtitle: "Cocina", icon: "Package", href: "/h/h1/maintenance/assets/a1" },
        { ref: HOME, title: "Casa", icon: "House", href: "/h/h1/maintenance/properties/p1" },
        { ref: FRIDGE, title: "Nevera", icon: "Package", href: "/h/h1/maintenance/assets/a2" },
      ];
      return options.targets?.(url.searchParams.get("q") ?? "") ?? Response.json({ items, nextCursor: null });
    }
    if (path === "/costs/similar") return (await options.similar?.()) ?? Response.json({ items: [] });
    if (path === "/costs/allocate" || path === "/costs/deallocate") {
      writes.push([path, await request.json()]);
      return (await options.write?.()) ?? Response.json({ expenseId: "e1" });
    }
    if (path === "/expenses/expenses/e1") return Response.json(expense());
    if (path === "") {
      const names = { expenses: "Gastos", maintenance: "Mantenimiento" };
      return Response.json({ ...household, currency: "EUR", locale: "es", modules: Object.entries(names).map(([id, name]) => ({ id, name, enabled: modules.includes(id), allowed: true, icon: "Box", version: 1 })) });
    }
    return Response.json({ items: [], nextCursor: null });
  };
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <ExpenseDetailPage household={household} registry={webRegistry} expenseId="e1" onRemoved={() => undefined} /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await renderWithApp(<RouterProvider router={router as never} />, { fetch });
  await screen.findByTestId("expense-detail");
  // El nombre del módulo y los botones llegan con el hogar.
  await waitFor(() => expect(screen.queryByText("Cargando…")).toBeNull());
  return { writes, state };
}

const target = async (name: string) => (await screen.findByText(name)).closest("button") as HTMLButtonElement;
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("imputar un gasto desde su detalle", () => {
  it("RF-NUC-174: «Imputar a…» enseña los destinos por módulo y tipo, envía lo que se veía (nada) y se cierra", async () => {
    const { writes, state } = await show({
      write: () => {
        state.allocation = ALLOCATED;
        return Response.json({ id: "c1" });
      },
    });
    await userEvent.click(await screen.findByTestId("expense-allocate"));
    expect(screen.getByText(/pero no el ticket/)).toBeDefined();
    const boiler = await target("Caldera");
    expect(boiler.textContent).toBe("CalderaCocina");
    const headings = within(screen.getByTestId("allocation-targets")).getAllByRole("heading", { hidden: true });
    expect(headings.map((heading) => [heading.textContent, heading.closest("section")?.querySelectorAll("button").length])).toEqual([["Mantenimiento · Vivienda", 1], ["Mantenimiento · Elemento", 2]]);
    fireEvent.click(boiler);
    await waitFor(() => expect(screen.queryByTestId("allocation-targets")).toBeNull());
    expect(writes).toEqual([["/costs/allocate", { expenseId: "e1", subject: BOILER, expectedSubject: null }]]);
    expect(screen.getByTestId("expense-allocation").textContent).toBe("Caldera · Cocina");
    expect(within(screen.getByTestId("expense-allocation")).getByRole("link").getAttribute("href")).toBe("/h/h1/maintenance/assets/a1");
    expect(screen.queryByTestId("expense-allocate")).toBeNull();
  });

  it("RF-NUC-174: una doble pulsación hace una sola petición", async () => {
    let answer: (response: Response) => void = () => undefined;
    const { writes } = await show({ write: () => new Promise<Response>((resolve) => (answer = resolve)) });
    await userEvent.click(await screen.findByTestId("expense-allocate"));
    const boiler = await target("Caldera");
    await userEvent.dblClick(boiler);
    await waitFor(() => expect(boiler.disabled).toBe(true));
    fireEvent.click(await target("Nevera"));
    await waitFor(() => expect(writes).toHaveLength(1));
    answer(Response.json({ id: "c1" }));
    await waitFor(() => expect(screen.queryByTestId("allocation-targets")).toBeNull());
    expect(writes).toHaveLength(1);
  });

  it("RF-NUC-174 CA11: si el destino tiene un registro con el mismo importe y fecha cercana, avisa y deja seguir o elegir otro", async () => {
    const source = { ref: { moduleId: "maintenance", entityType: "intervention", entityId: "i1" }, title: "Cambio de junta", icon: "Wrench", href: "/h/h1/maintenance/interventions/i1" };
    const { writes } = await show({ similar: () => Response.json({ items: [{ source, amountCents: 1_200, currency: "EUR", date: "2026-11-30" }] }) });
    await userEvent.click(await screen.findByTestId("expense-allocate"));
    fireEvent.click(await target("Caldera"));
    const notice = await screen.findByTestId("allocation-similar");
    expect(notice.textContent).toMatch(/«Caldera» ya tiene un registro.*Cambio de junta · 12,00.€ · 30 nov 2026/);
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByTestId("allocation-similar-back"));
    fireEvent.click(await target("Caldera"));
    await screen.findByTestId("allocation-similar");
    fireEvent.click(screen.getByRole("button", { name: "Imputar de todos modos", hidden: true }));
    await waitFor(() => expect(writes).toEqual([["/costs/allocate", { expenseId: "e1", subject: BOILER, expectedSubject: null }]]));
  });

  it("RF-NUC-174 CA11: si la comprobación falla se imputa igual", async () => {
    const failing = await show({ similar: () => Response.json({}, { status: 500 }) });
    await userEvent.click(await screen.findByTestId("expense-allocate"));
    fireEvent.click(await target("Caldera"));
    await waitFor(() => expect(failing.writes).toHaveLength(1));
  });

  it("RF-NUC-174 CA11: cerrar el diálogo mientras se comprueba no imputa nada", async () => {
    let answer: (response: Response) => void = () => undefined;
    const { writes } = await show({ similar: () => new Promise<Response>((resolve) => (answer = resolve)) });
    await userEvent.click(await screen.findByTestId("expense-allocate"));
    fireEvent.click(await target("Caldera"));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar", hidden: true }));
    answer(Response.json({ items: [] }));
    await settle();
    expect(writes).toEqual([]);
  });

  it("RF-NUC-174: busca, y distingue sin resultados, sin destinos y error con reintento", async () => {
    let broken = true;
    await show({
      targets: (q) => {
        if (q === "" && broken) return Response.json({ defined: false, code: "FORBIDDEN", status: 403, message: "No tienes permiso para hacer esto" }, { status: 403 });
        return Response.json({ items: [], nextCursor: null });
      },
    });
    await userEvent.click(await screen.findByTestId("expense-allocate"));
    expect((await screen.findByRole("alert", { hidden: true })).textContent).toBe("No tienes permiso para hacer esto");
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Reintentar", hidden: true }));
    await screen.findByText("Todavía no hay nada a lo que imputar este gasto");
    fireEvent.change(screen.getByLabelText("Buscar"), { target: { value: "zzz" } });
    await screen.findByText("Nada coincide con la búsqueda");
  });

  it("RF-NUC-174: «Cambiar» envía a qué estaba imputado; un 409 se enseña, el diálogo sigue abierto y no se pisa lo nuevo", async () => {
    const message = "Alguien ha cambiado a la vez a qué está imputado este gasto. Míralo de nuevo antes de cambiarlo";
    const { writes, state } = await show({
      allocation: ALLOCATED,
      write: () => {
        state.allocation = { ...ALLOCATED, entityId: "a3", title: "Lavadora" };
        return Response.json({ defined: true, code: "COST_ALLOCATION_CONFLICT", status: 409, message }, { status: 409 });
      },
    });
    await userEvent.click(await screen.findByTestId("expense-allocation-change"));
    await waitFor(async () => expect((await target("Nevera")).disabled).toBe(false));
    expect(within(screen.getByTestId("allocation-targets")).getByText("Cocina · Imputado ahora").closest("button")?.disabled).toBe(true);
    fireEvent.click(await target("Nevera"));
    expect((await screen.findByTestId("allocation-error")).textContent).toBe(message);
    await waitFor(() => expect(screen.getByTestId("expense-allocation").textContent).toContain("Lavadora"));
    fireEvent.click(await target("Nevera"));
    await waitFor(() => expect(writes).toHaveLength(2));
    // Lo que se veía al abrir, no lo recién leído.
    for (const write of writes) expect(write).toEqual(["/costs/allocate", { expenseId: "e1", subject: FRIDGE, expectedSubject: BOILER }]);
  });

  it("RF-NUC-174: «Quitar» pide confirmación, dice que el gasto no se borra y envía a qué estaba imputado", async () => {
    const { writes, state } = await show({
      allocation: ALLOCATED,
      write: () => {
        state.allocation = null;
        return Response.json({ expenseId: "e1" });
      },
    });
    await userEvent.click(await screen.findByTestId("expense-allocation-remove"));
    const body = screen.getByText(/El gasto no se borra.*«Caldera»/);
    expect(writes).toEqual([]);
    fireEvent.click(within(body.closest("dialog") as HTMLElement).getByRole("button", { name: "Quitar", hidden: true }));
    await waitFor(() => expect(writes).toEqual([["/costs/deallocate", { expenseId: "e1", expectedSubject: BOILER }]]));
    await screen.findByTestId("expense-allocate");
    expect(screen.queryByTestId("expense-allocation")).toBeNull();
  });

  it("RF-NUC-174: avisa de que el coste imputado cambia con el gasto y, antes de borrarlo, de dónde desaparece", async () => {
    await show({ allocation: ALLOCATED });
    expect(screen.getByTestId("expense-allocation-note")).toBeDefined();
    await userEvent.click(screen.getByTestId("expense-delete"));
    expect(screen.getByTestId("expense-allocation-delete-note").textContent).toBe("Está imputado a «Caldera»: al borrarlo, su importe deja de contar allí");
  });

  it("RF-NUC-174: si no se puede ver la entidad, solo el módulo, sin enlace ni botones", async () => {
    await show({ allocation: { moduleId: "maintenance" } as ExpenseAllocation });
    await waitFor(() => expect(screen.getByTestId("expense-allocation").textContent).toBe("Mantenimiento"));
    expect(within(screen.getByTestId("expense-allocation")).queryByRole("link")).toBeNull();
    expect(screen.queryByTestId("expense-allocation-change")).toBeNull();
    expect(screen.queryByTestId("expense-allocation-remove")).toBeNull();
    expect(screen.queryByTestId("expense-allocate")).toBeNull();
    // Al borrarlo también se avisa, sin decir de qué entidad.
    await userEvent.click(screen.getByTestId("expense-delete"));
    expect(screen.getByTestId("expense-allocation-delete-note").textContent).toContain("«Mantenimiento»");
  });

  it.each<[string, Options]>([
    ["sin poder editar el gasto", { permissions: PERMISSIONS.filter((key) => !key.startsWith("expenses.expense.update")) }],
    ["sin poder registrar costes en el destino", { permissions: PERMISSIONS.filter((key) => key !== "maintenance.intervention.create") }],
    ["sin poder ver los costes del destino", { permissions: PERMISSIONS.filter((key) => key !== "maintenance.intervention.readCosts") }],
    ["con el módulo desactivado", { modules: ["expenses"] }],
    ["con el hogar saldando cuentas", { status: "SETTLING" }],
    ["si el gasto ya viene de otro módulo", { origin: { moduleId: "maintenance", entityType: "intervention", entityId: "i1" } as Expense["origin"] }],
  ])("RF-NUC-174: no se ofrece %s", async (_name, options) => {
    await show(options);
    await settle();
    expect(screen.queryByTestId("expense-allocate")).toBeNull();
  });

  it("RF-NUC-174: ya imputado, sin permiso en el destino se ve a qué, sin «Cambiar» ni «Quitar»", async () => {
    await show({ allocation: ALLOCATED, permissions: PERMISSIONS.filter((key) => key !== "maintenance.intervention.create") });
    await settle();
    expect(screen.getByTestId("expense-allocation").textContent).toContain("Caldera");
    expect(screen.queryByTestId("expense-allocation-change")).toBeNull();
    expect(screen.queryByTestId("expense-allocation-remove")).toBeNull();
  });
});
