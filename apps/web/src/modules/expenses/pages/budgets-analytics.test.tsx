import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { todayIn } from "@fogarr/core/lib/dates";
import { analyticsRange, monthsBetween } from "@fogarr/module-expenses/domain/analytics";
import { addMonths, monthOf } from "@fogarr/module-expenses/domain/budgets";
import type { HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { analyticsFilters, parseAnalyticsSearch, type AnalyticsSearch } from "../components/analytics-search";
import { AnalyticsPage } from "./analytics-page";
import { BudgetsPage } from "./budgets-page";

// Consumo por miembro (RF-GAS-50 CA1) y analítica por periodo y persona (RF-GAS-55 CA2) con los hooks y
// los textos de verdad; el servidor de prueba aplica el mismo rango que el real.

const BASE = "/api/v1/households/h1";
const view = (type = "HOME"): HouseholdView => ({ id: "h1", name: "Casa", type, status: "ACTIVE", timezone: "Europe/Madrid", icon: null, member: { id: "ana", displayName: "Ana", role: "OWNER" }, modules: ["expenses"], permissions: ["expenses.budget.read", "expenses.analytics.read"] });
const person = (id: string, displayName: string, status = "ACTIVE") => ({ id, displayName, avatar: null, color: null, role: "MEMBER", status, hasAccount: true, isSelf: id === "ana", joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null });
const MEMBERS = [person("ana", "Ana"), person("bea", "Bea"), person("exa", "Exa", "FORMER")];
const NOW = monthOf(todayIn("Europe/Madrid", new Date()));
const plain = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");

function summaryOf(params: URLSearchParams): Response {
  const range = analyticsRange(NOW, params.get("from") ?? undefined, params.get("to") ?? undefined);
  if (!range) return Response.json({ defined: true, code: "INVALID_MONTH", status: 422, message: "un presupuesto se fija desde…" }, { status: 422 });
  const memberId = params.get("memberId") ?? "ana";
  if (!MEMBERS.some((member) => member.id === memberId)) return Response.json({ defined: false, code: "NOT_FOUND", status: 404, message: "No existe" }, { status: 404 });
  const months = monthsBetween(range.from, range.to).map((month) => ({ month, totalCents: 1000, shareCents: 400, count: 1 }));
  return Response.json({
    currency: "EUR", ...range, currentMonth: NOW, memberId, months, categories: [{ categoryId: "food", totalCents: 1000, shareCents: 400, count: 1 }], totalCents: 1000, shareCents: 400, count: 1, monthlyAverageCents: 1000,
    month: { month: range.to, totalCents: 1000, shareCents: 400, count: 1, topCategoryId: "food", previousTotalCents: 0 },
    balance: months.map(({ month }) => ({ month, balanceCents: 100 })), topExpenses: [],
  });
}

async function show(component: () => React.ReactElement, budgets?: object) {
  const summaries: string[] = [];
  const fetch = (request: Request): Response => {
    const url = new URL(request.url);
    const path = url.pathname.replace(BASE, "");
    if (path === "") return Response.json({ ...view(), currency: "EUR", locale: "es", modules: [] });
    if (path === "/members") return Response.json({ items: MEMBERS, nextCursor: null });
    if (path === "/expenses/categories") return Response.json({ items: [{ id: "food", key: "food", name: "Comida", emoji: "🛒", hex: "#22aa22", isSystem: true, position: 0 }] });
    if (path === "/expenses/budgets") return Response.json(budgets);
    if (path === "/expenses/analytics/summary") {
      summaries.push(url.searchParams.toString());
      return summaryOf(url.searchParams);
    }
    return Response.json({ items: [], nextCursor: null, currency: "EUR", from: "", to: "" });
  };
  const router = createRouter({ routeTree: createRootRoute({ component }), history: createMemoryHistory({ initialEntries: ["/"] }) });
  await renderWithApp(<RouterProvider router={router as never} />, { fetch });
  return summaries;
}

describe("quién ha gastado cada presupuesto", () => {
  const budgets = (members?: object[]) => ({
    items: [{ budget: { id: "b1", categoryId: "food", amountCents: 20_000, validFrom: `${NOW}-01`, validTo: null }, spentCents: 10_000, percentage: 50, status: "OK", ...(members ? { members } : {}) }],
    nextCursor: null, month: NOW, currentMonth: NOW, unbudgeted: [],
  });
  const page = (type?: string) => () => <BudgetsPage household={view(type)} month={undefined} onMonth={() => undefined} />;

  it("RF-GAS-50 CA1: despliega nombre, parte e importe de cada uno, también de quien salió del hogar", async () => {
    await show(page(), budgets([{ memberId: "ana", shareCents: 7_470 }, { memberId: "bea", shareCents: 30 }, { memberId: "exa", shareCents: 2_500 }]));
    const details = (await screen.findByTestId("budget-members")) as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.getAttribute("aria-label")).toBe("Quién ha gastado en Comida");
    expect([...details.querySelectorAll("li")].map((item) => [...item.children].map((child) => plain(child.textContent)))).toEqual([
      ["Ana", "75 %", "74,70 €"],
      ["Bea", "menos del 1 %", "0,30 €"],
      ["Exa", "25 %", "25,00 €"],
    ]);
  });

  it("RF-GAS-50 CA1: con un servidor antiguo, que no manda el reparto, no sale nada", async () => {
    await show(page(), budgets());
    await screen.findByTestId("budget-spent");
    expect(screen.queryByTestId("budget-members")).toBeNull();
  });

  it("RF-GAS-50 CA1, RF-GAS-03: en el hogar personal no se desglosa: todo es de su dueño", async () => {
    await show(page("PERSONAL"), budgets([{ memberId: "ana", shareCents: 10_000 }]));
    await screen.findByTestId("budget-spent");
    expect(screen.queryByTestId("budget-members")).toBeNull();
  });
});

describe("periodo y persona de la analítica", () => {
  let url: AnalyticsSearch = {};
  function analytics(initial: AnalyticsSearch, type?: string) {
    url = initial;
    return function Page() {
      const [search, setSearch] = useState(initial);
      const onSearch = (next: AnalyticsSearch) => {
        url = next;
        setSearch(next);
      };
      return <AnalyticsPage household={view(type)} search={search} onSearch={onSearch} />;
    };
  }
  const showing = async () => plain((await screen.findByTestId("analytics-showing")).textContent);

  it("RF-GAS-55 CA2: la URL admite un periodo corto, dos meses y una persona; lo que no se entiende se ignora", () => {
    expect(parseAnalyticsSearch({})).toEqual({});
    expect(parseAnalyticsSearch({ months: 12, member: "bea" })).toEqual({ months: 12, member: "bea" });
    expect(parseAnalyticsSearch({ months: "3" })).toEqual({ months: 3 });
    expect(parseAnalyticsSearch({ months: 6 })).toEqual({});
    expect(parseAnalyticsSearch({ months: 500, member: 7 })).toEqual({});
    expect(parseAnalyticsSearch({ from: "2026-01", to: "2026-03", months: 3 })).toEqual({ from: "2026-01", to: "2026-03" });
    expect(parseAnalyticsSearch({ from: "2026-01", to: "marzo" })).toEqual({});
    expect(analyticsFilters({}, "2026-02")).toEqual({});
    expect(analyticsFilters({ months: 3, member: "bea" }, "2026-02")).toEqual({ from: "2025-12", to: "2026-02", memberId: "bea" });
  });

  it("RF-GAS-55 CA2: al elegir a otra persona, los textos dejan de decir «mi parte» y «mi saldo»", async () => {
    const summaries = await show(analytics({}));
    expect(await showing()).toContain("tu parte y tu saldo");
    expect(summaries).toEqual([""]);
    expect(screen.getByText("Evolución de mi saldo", { selector: "h2" })).toBeDefined();

    const select = await screen.findByLabelText("Ver la parte de");
    expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["Ana (tú)", "Bea", "Exa (ya no está en el hogar)"]);
    fireEvent.change(select, { target: { value: "bea" } });
    await waitFor(async () => expect(await showing()).toContain("parte y saldo de Bea"));
    expect(url).toEqual({ member: "bea" });
    expect(screen.getByText("Evolución del saldo de Bea", { selector: "h2" })).toBeDefined();
    expect(plain(screen.getByTestId("stat-month-total").textContent)).toContain("Parte de Bea: 4,00 €");
    expect(screen.getByTestId("chart-monthly").getAttribute("aria-label")).toContain("total y parte de Bea");
    expect(screen.getByTestId("expenses-analytics").textContent).not.toMatch(/mi parte|mi saldo/i);
    fireEvent.change(select, { target: { value: "ana" } });
    await waitFor(() => expect(url).toEqual({}));
  });

  it("RF-GAS-55 CA2: «Últimos 3 meses» y dos meses elegidos; un rango de más de 24 no se pide y se explica", async () => {
    const summaries = await show(analytics({ member: "bea" }));
    await showing();
    fireEvent.change(screen.getByLabelText("Periodo"), { target: { value: "3" } });
    await waitFor(() => expect(screen.getByTestId("analytics-showing").dataset["from"]).toBe(addMonths(NOW, -2)));
    expect(url).toEqual({ months: 3, member: "bea" });

    fireEvent.change(screen.getByLabelText("Periodo"), { target: { value: "custom" } });
    const before = summaries.length;
    fireEvent.change(screen.getByLabelText("Desde el mes"), { target: { value: "2023-12" } });
    fireEvent.change(screen.getByLabelText("Hasta el mes"), { target: { value: "2025-12" } });
    fireEvent.click(screen.getByRole("button", { name: "Ver estos meses" }));
    expect(screen.getByRole("alert").textContent).toContain("caben 24 meses como mucho");
    expect(summaries).toHaveLength(before);
    fireEvent.change(screen.getByLabelText("Desde el mes"), { target: { value: "2024-01" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver estos meses" }));
    await waitFor(async () => expect(await showing()).toBe("De enero de 2024 a diciembre de 2025 · parte y saldo de Bea"));
    expect(url).toEqual({ from: "2024-01", to: "2025-12", member: "bea" });
    // Ya no son «los últimos» ni «el mes»: se dicen los meses.
    expect(plain(screen.getByTestId("stat-month-total").textContent)).toContain("Total de diciembre de 2025");
    expect(screen.getByTestId("stat-average").textContent).toContain("24 meses");
    expect(screen.getByTestId("expenses-analytics").textContent).toContain("Total de enero de 2024 a diciembre de 2025");
    // Con 24 meses se rotula uno de cada tres, pero hay barras de todos.
    expect(screen.getByTestId("chart-monthly").querySelectorAll("[data-month]")).toHaveLength(24);
    expect(screen.getByTestId("chart-monthly").querySelectorAll("[data-month] > text")).toHaveLength(8);
    expect(screen.getByText(/últimos 3 meses de todo el hogar/)).toBeDefined();
  });

  it("RF-GAS-55 CA2: un enlace con un rango que no vale lo explica y vuelve a los últimos 6 meses", async () => {
    await show(analytics({ from: "2025-06", to: "2025-01" }));
    expect((await screen.findByTestId("analytics-error")).textContent).toContain("Ese periodo no vale");
    fireEvent.click(screen.getByRole("button", { name: "Ver los últimos 6 meses" }));
    await waitFor(() => expect(screen.getByTestId("analytics-showing").dataset["to"]).toBe(NOW));
    expect(url).toEqual({});
  });

  it("RF-GAS-55 CA2: un enlace con alguien que no es del hogar lo dice y ofrece ver la parte propia", async () => {
    await show(analytics({ months: 3, member: "nadie" }));
    expect((await screen.findByTestId("analytics-error")).textContent).toBe("Esa persona no es de este hogar.");
    fireEvent.click(screen.getByRole("button", { name: "Ver mi parte" }));
    expect(await showing()).toContain("tu parte y tu saldo");
    expect(url).toEqual({ months: 3 });
  });

  it("RF-GAS-55 CA2: en el hogar personal hay periodo pero no persona, aunque venga en el enlace", async () => {
    const summaries = await show(analytics({ months: 12, member: "bea" }, "PERSONAL"));
    expect(await showing()).toMatch(/^De .+ a .+ de \d{4}$/);
    expect(summaries).toEqual([`from=${addMonths(NOW, -11)}&to=${NOW}`]);
    expect(within(screen.getByTestId("analytics-filters")).getAllByRole("combobox")).toHaveLength(1);
  });
});
