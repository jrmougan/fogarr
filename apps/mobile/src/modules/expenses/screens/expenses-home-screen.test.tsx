import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import expensesEs from "@fogarr/module-expenses/i18n/es.json";
import type { ExpenseSearch } from "@fogarr/module-expenses/domain/types";
import { I18nProvider } from "@/core/i18n";
import { expense as mockExpense } from "../data/fixtures";
import ExpensesHomeScreen from "./expenses-home-screen";

// La pantalla de verdad con los textos de verdad. La cronología (`useExpenseTimeline`) se
// sustituye para anotar el filtro que recibe y devolver lo que daría el servidor; el resumen
// del mes es la respuesta de `contract.expenses.analytics.summary` tal cual: nada se suma aquí.
const mockSearches: ExpenseSearch[] = [];
let mockPermissions: string[] = [];
let mockAnalyticsCalls = 0;
let mockSummary: { count: number; totalCents: number } | null = null;
let mockHiddenPending = 0;

jest.mock("expo-router", () => ({ useRouter: () => ({ push: () => undefined }) }));
jest.mock("@/core/household", () => ({ useHouseholdId: () => "h1" }));
jest.mock("@fogarr/core/client", () => ({
  useHousehold: () => ({
    data: { id: "h1", type: "HOME", status: "ACTIVE", currency: "EUR", timezone: "Europe/Madrid", permissions: mockPermissions, member: { id: "m-ana" } },
  }),
  useMembers: () => ({
    data: {
      items: [
        { id: "m-ana", displayName: "Ana" },
        { id: "m-bea", displayName: "Bea" },
      ],
    },
  }),
}));
jest.mock("@fogarr/module-expenses/client/use-balances", () => ({ useBalances: () => ({ data: undefined }) }));
jest.mock("@fogarr/module-expenses/client/use-settlements", () => ({ usePendingSettlements: () => ({ data: { items: [] } }) }));
jest.mock("@fogarr/module-expenses/client/use-analytics", () => ({
  useAnalyticsSummary: () => {
    mockAnalyticsCalls += 1;
    return {
      data: {
        currency: "EUR",
        // El mes en curso según el servidor, con su categoría principal y el mes anterior.
        month: { month: "2026-12", totalCents: 34567, shareCents: 17000, count: 9, topCategoryId: "cat-food", previousTotalCents: 30000 },
      },
    };
  },
}));
jest.mock("../components/settlement-actions", () => ({ SettlementActions: () => null }));
jest.mock("../data/hooks", () => ({
  useExpenseTimeline: (_householdId: string, search: ExpenseSearch = {}) => {
    mockSearches.push(search);
    const filtered = Object.values(search).some((value) => value !== undefined);
    const items = filtered ? [] : [mockExpense({ id: "e1", description: "Pan" })];
    return {
      query: { isPending: false, isError: false, data: { pages: [] }, hasNextPage: false },
      items,
      pending: [],
      receipts: new Map(),
      failedCount: 0,
      filtered,
      hiddenPendingCount: filtered ? mockHiddenPending : 0,
      summary: mockSummary,
      online: true,
      updatedAt: null,
    };
  },
  useExpenseFormData: () => ({
    data: {
      categories: [
        { id: "cat-food", key: "food", name: "Comida", emoji: "🛒" },
        { id: "cat-other", key: "other", name: "Otros", emoji: "📦" },
      ],
      tags: [{ id: "tag-trip", name: "Viaje", color: "#8b5cf6" }],
    },
  }),
}));

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider moduleMessages={{ es: [expensesEs], gl: [], en: [] }}>{children}</I18nProvider>;
const lastSearch = () => mockSearches.at(-1) ?? {};
const defined = (search: ExpenseSearch) => Object.fromEntries(Object.entries(search).filter(([, value]) => value !== undefined));
const text = (testID: string) => {
  const flatten = (node: unknown): string => {
    if (node === null || node === undefined || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(flatten).join("");
    return flatten((node as { props?: { children?: unknown } }).props?.children);
  };
  return flatten(screen.getByTestId(testID)).replace(/\s/g, " ");
};

beforeEach(() => {
  mockSearches.length = 0;
  mockPermissions = ["expenses.expense.create", "expenses.analytics.read"];
  mockAnalyticsCalls = 0;
  mockSummary = null;
  mockHiddenPending = 0;
});

describe("inicio de Gastos (aplicación): resumen del mes", () => {
  it("RF-GAS-56 CA4 (inicio de la aplicación): el resumen del mes enseña total, categoría principal y variación tal como llegan de la analítica", async () => {
    await render(<ExpensesHomeScreen />, { wrapper });
    expect(text("expenses-month-summary")).toBe("345,67 €");
    expect(text("expenses-month-summary-category")).toBe("Categoría principal: Comida");
    // 34 567 frente a 30 000: un 15 % más (entero, de `percentChange` del paquete).
    expect(text("expenses-month-summary-change")).toBe("↑ 15 % más que el mes anterior");
    expect(screen.getByText("Total de diciembre")).toBeTruthy();
  });

  it("RF-GAS-56 CA4 (inicio de la aplicación): sin `expenses.analytics.read` no se pide ni se enseña", async () => {
    mockPermissions = ["expenses.expense.create"];
    await render(<ExpensesHomeScreen />, { wrapper });
    expect(screen.queryByTestId("expenses-month-summary")).toBeNull();
    expect(mockAnalyticsCalls).toBe(0);
  });
});

describe("inicio de Gastos (aplicación): filtros de la cronología", () => {
  it("RF-GAS-07 (aplicación): categoría, etiqueta, quién pagó, texto y «Con ticket» llegan a la cronología como filtro; «Quitar filtros» los quita", async () => {
    await render(<ExpensesHomeScreen />, { wrapper });
    expect(defined(lastSearch())).toEqual({});
    expect(screen.queryByTestId("expense-filter-category")).toBeNull();

    await fireEvent.press(screen.getByTestId("expense-filters-toggle"));
    await fireEvent.press(screen.getByTestId("expense-filter-category-cat-food"));
    await fireEvent.press(screen.getByTestId("expense-filter-tag-tag-trip"));
    await fireEvent.press(screen.getByTestId("expense-filter-payer-m-bea"));
    await fireEvent.changeText(screen.getByTestId("expense-filter-q"), "  pan  ");
    await fireEvent.press(screen.getByTestId("expense-filter-q-submit"));
    await fireEvent.press(screen.getByTestId("expense-filter-receipt"));
    expect(defined(lastSearch())).toEqual({ category: "cat-food", tag: "tag-trip", payer: "m-bea", q: "pan", receipt: "yes" });
    expect(text("expense-filters-count")).toBe("5 filtros");
    expect(text("expenses-empty")).toBe(expensesEs.expenses.home.emptyFiltered);

    // Tocar otra vez una ficha marcada la quita; «Todas» también.
    await fireEvent.press(screen.getByTestId("expense-filter-tag-tag-trip"));
    await fireEvent.press(screen.getByTestId("expense-filter-payer-all"));
    expect(defined(lastSearch())).toEqual({ category: "cat-food", q: "pan", receipt: "yes" });

    await fireEvent.press(screen.getByTestId("expense-filters-clear"));
    expect(defined(lastSearch())).toEqual({});
    expect(screen.getByTestId("expense-filter-q").props.value).toBe("");
    expect(screen.queryByTestId("expense-filters-clear")).toBeNull();
  });

  it("RF-GAS-07 CA4 (aplicación): el periodo rápido rellena el rango con «hoy» del hogar y las fechas tecleadas solo se aplican completas", async () => {
    jest.useFakeTimers({ now: new Date("2026-12-11T10:00:00Z"), doNotFake: ["nextTick", "setImmediate"] });
    try {
      await render(<ExpensesHomeScreen />, { wrapper });
      await fireEvent.press(screen.getByTestId("expense-filters-toggle"));
      await fireEvent.press(screen.getByTestId("expense-filter-period-month"));
      expect(defined(lastSearch())).toEqual({ from: "2026-12-01", to: "2026-12-31" });
      // El periodo es un solo filtro aunque fije los dos extremos.
      expect(text("expense-filters-count")).toBe("1 filtro");
      expect(screen.getByTestId("expense-filter-from").props.value).toBe("2026-12-01");
      expect(screen.getByTestId("expense-filter-to").props.value).toBe("2026-12-31");

      await fireEvent.press(screen.getByTestId("expense-filter-period-week"));
      expect(defined(lastSearch())).toEqual({ from: "2026-12-05", to: "2026-12-11" });

      // A medio teclear no se pide nada nuevo y se avisa; completa, se aplica y es un rango propio.
      const before = mockSearches.length;
      await fireEvent.changeText(screen.getByTestId("expense-filter-from"), "2026-11");
      expect(screen.getByTestId("expense-filter-from-invalid")).toBeTruthy();
      expect(defined(lastSearch())).toEqual({ from: "2026-12-05", to: "2026-12-11" });
      expect(mockSearches.slice(before).every((search) => search.from === "2026-12-05")).toBe(true);
      await fireEvent.changeText(screen.getByTestId("expense-filter-from"), "2026-11-15");
      expect(defined(lastSearch())).toEqual({ from: "2026-11-15", to: "2026-12-11" });
      expect(screen.getByTestId("expense-filter-period-range")).toBeTruthy();

      // Vaciar un extremo lo quita.
      await fireEvent.changeText(screen.getByTestId("expense-filter-to"), "");
      expect(defined(lastSearch())).toEqual({ from: "2026-11-15" });
      await fireEvent.press(screen.getByTestId("expense-filter-period-all"));
      expect(defined(lastSearch())).toEqual({});
      expect(screen.getByTestId("expense-filter-from").props.value).toBe("");
    } finally {
      jest.useRealTimers();
    }
  });

  it("RF-GAS-07 CA3 (aplicación): el resumen del filtro (número e importe) es el del servidor y, con filtros, se avisa de que no se ven los pendientes de enviar", async () => {
    mockSummary = { count: 3, totalCents: 4250 };
    mockHiddenPending = 2;
    await render(<ExpensesHomeScreen />, { wrapper });
    expect(text("expenses-summary")).toBe("3 gastos · 42,50 €");
    expect(screen.queryByTestId("expenses-pending-hidden")).toBeNull();
    await fireEvent.press(screen.getByTestId("expense-filters-toggle"));
    await fireEvent.press(screen.getByTestId("expense-filter-category-cat-other"));
    expect(text("expenses-pending-hidden")).toBe(expensesEs.expenses.app.pendingHiddenByFilters);
  });
});
