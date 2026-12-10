import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import expensesEs from "@fogarr/module-expenses/i18n/es.json";
import type { BudgetList } from "@fogarr/module-expenses/domain/types";
import { I18nProvider } from "@/core/i18n";
import BudgetsScreen from "./budgets-screen";

// La pantalla de verdad; los datos son los que devolvería `contract.expenses.budgets.list` por el
// hook compartido (`useBudgets`), que aquí anota el mes que se le pide. Nada se recalcula en la
// pantalla: porcentaje y semáforo salen tal cual de la respuesta.
const requestedMonths: Array<string | undefined> = [];
const mockOpened: string[] = [];
let mockOnline = true;
let mockPermissions: string[] = ["expenses.budget.read"];
let mockBudgets: { data: BudgetList | undefined; isPending: boolean; isError: boolean; error: unknown; dataUpdatedAt: number; refetch: () => Promise<unknown> };

const budget = (id: string, categoryId: string, amountCents: number) => ({ id, categoryId, amountCents, validFrom: "2026-01-01", validTo: null });
const DECEMBER: BudgetList = {
  month: "2026-12",
  currentMonth: "2026-12",
  nextCursor: null,
  items: [
    // El servidor manda el porcentaje truncado y el semáforo: la pantalla no los recalcula.
    { budget: budget("b-food", "cat-food", 20000), spentCents: 25000, percentage: 125, status: "OVER" },
    { budget: budget("b-home", "cat-home", 10000), spentCents: 8500, percentage: 85, status: "WARNING" },
    { budget: budget("b-fun", "cat-fun", 5000), spentCents: 1000, percentage: 20, status: "OK" },
  ],
  unbudgeted: [{ categoryId: "cat-other", spentCents: 4250 }],
};

jest.mock("expo-router", () => ({ Stack: { Screen: () => null } }));
jest.mock("@/core/household", () => ({ useHouseholdId: () => "h1" }));
jest.mock("@/core/cache", () => ({ useOnline: () => mockOnline }));
jest.mock("@/core/auth", () => ({
  useConnection: () => ({ server: { url: "https://casa.example" } }),
  webUrl: (base: string, path: string) => `${base}${path}`,
  openInBrowser: async (url: string) => {
    mockOpened.push(url);
  },
}));
jest.mock("@fogarr/core/client", () => ({
  useHousehold: () => ({ data: { id: "h1", status: "ACTIVE", currency: "EUR", permissions: mockPermissions } }),
}));
jest.mock("@fogarr/module-expenses/client/use-categories", () => ({
  useCategories: () => ({
    data: {
      items: [
        { id: "cat-food", key: "food", name: "Comida", emoji: "🛒" },
        { id: "cat-home", key: "home", name: "Casa", emoji: "🏠" },
        { id: "cat-fun", key: "fun", name: "Ocio", emoji: "🎉" },
        { id: "cat-other", key: "other", name: "Otros", emoji: "📦" },
      ],
    },
  }),
}));
jest.mock("@fogarr/module-expenses/client/use-budgets", () => ({
  useBudgets: (_householdId: string, month?: string) => {
    requestedMonths.push(month);
    return mockBudgets;
  },
}));

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider moduleMessages={{ es: [expensesEs], gl: [], en: [] }}>{children}</I18nProvider>;

beforeEach(() => {
  requestedMonths.length = 0;
  mockOpened.length = 0;
  mockOnline = true;
  mockPermissions = ["expenses.budget.read"];
  mockBudgets = { data: DECEMBER, isPending: false, isError: false, error: null, dataUpdatedAt: Date.UTC(2026, 11, 10), refetch: async () => undefined };
});

describe("BudgetsScreen (aplicación, solo lectura)", () => {
  it("RF-GAS-48 (aplicación, solo lectura): cada categoría con gastado, límite, porcentaje y semáforo de la API, y el resto en «Sin presupuesto»", async () => {
    await render(<BudgetsScreen />, { wrapper });
    expect(screen.getByTestId("budget-month").props.children).toBe("Diciembre de 2026");

    expect(screen.getByTestId("budget-percent-cat-food").props.children).toBe("✕ 125 %");
    expect(screen.getByTestId("budget-status-cat-food").props.children).toBe("Presupuesto superado");
    expect(screen.getByTestId("budget-spent-cat-food").props.children).toMatch(/250,00\s€ de 200,00\s€/);
    expect(screen.getByTestId("budget-percent-cat-home").props.children).toBe("! 85 %");
    expect(screen.getByTestId("budget-status-cat-home").props.children).toBe("Cerca del límite");
    expect(screen.getByTestId("budget-status-cat-fun").props.children).toBe("Dentro del presupuesto");

    // La barra se recorta al 100 % aunque el gasto lo pase.
    const bars = screen.getAllByRole("progressbar");
    expect(bars.map((bar) => bar.props.accessibilityValue.now)).toEqual([100, 85, 20]);
    expect(bars[0]?.props.accessibilityLabel).toBe("Presupuesto de Comida");

    expect(screen.getByTestId("unbudgeted-cat-other")).toBeTruthy();
    expect(screen.getByText(/Gastado este mes: 42,50\s€/)).toBeTruthy();
  });

  it("RF-GAS-49 (aplicación): el selector de mes pide el mes anterior y el siguiente, y vuelve al mes en curso sin pedir ninguno", async () => {
    await render(<BudgetsScreen />, { wrapper });
    expect(requestedMonths.at(-1)).toBeUndefined();
    expect(screen.queryByTestId("budget-current")).toBeNull();

    // Lo que llega al pedir un mes pasado (noviembre): aparece «Ir al mes actual».
    mockBudgets = { ...mockBudgets, data: { ...DECEMBER, month: "2026-11", items: [], unbudgeted: [] } };
    await fireEvent.press(screen.getByTestId("budget-previous"));
    expect(requestedMonths.at(-1)).toBe("2026-11");
    expect(screen.getByTestId("budget-current")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("budget-next"));
    expect(requestedMonths.at(-1)).toBeUndefined();
    await fireEvent.press(screen.getByTestId("budget-previous"));
    expect(requestedMonths.at(-1)).toBe("2026-10");
    expect(screen.getByTestId("budgets-empty")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("budget-current"));
    expect(requestedMonths.at(-1)).toBeUndefined();
  });

  it("RF-GAS-48 (aplicación, solo lectura): no hay controles para fijar, cambiar ni quitar; quien puede gestionarlos tiene «Cambiar en la web»", async () => {
    const { unmount } = await render(<BudgetsScreen />, { wrapper });
    expect(screen.queryByText("Fijar presupuesto")).toBeNull();
    expect(screen.queryByText("Cambiar")).toBeNull();
    expect(screen.queryByText("Quitar")).toBeNull();
    expect(screen.queryByTestId("budgets-open-web")).toBeNull();
    await unmount();

    mockPermissions = ["expenses.budget.read", "expenses.budget.manage"];
    await render(<BudgetsScreen />, { wrapper });
    await fireEvent.press(screen.getByTestId("budgets-open-web"));
    expect(mockOpened).toEqual(["https://casa.example/h/h1/expenses/budgets"]);
  });

  it("RF-GAS-48 (aplicación, sin conexión): enseña lo último guardado con el aviso, y si nunca se descargó lo dice", async () => {
    mockOnline = false;
    const { unmount } = await render(<BudgetsScreen />, { wrapper });
    expect(screen.getByTestId("expenses-offline")).toBeTruthy();
    expect(screen.getByTestId("budget-percent-cat-food")).toBeTruthy();
    await unmount();

    mockBudgets = { ...mockBudgets, data: undefined, isPending: true, dataUpdatedAt: 0 };
    await render(<BudgetsScreen />, { wrapper });
    expect(screen.getByText(/Esto aún no se ha descargado en este dispositivo/)).toBeTruthy();
  });
});
