import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import expensesEs from "@fogarr/module-expenses/i18n/es.json";
import type { Balances, MemberBalance } from "@fogarr/module-expenses/domain/types";
import { I18nProvider } from "@/core/i18n";
import { BalanceWidget, RECENT_WIDGET_EXPENSES, RecentExpensesWidget } from "./expenses-widgets";

// Los widgets nativos de verdad con los textos de verdad; los datos son los que devolverían
// `households.get`, `expenses.balances.get` y `expenses.expenses.list` por los hooks compartidos.
// Nada se recalcula aquí: las cifras salen de la respuesta a través de `balanceSummary`.
let mockType = "HOME";
let mockBalances: Balances;
const mockLimits: Array<number | undefined> = [];

jest.mock("expo-router", () => ({ useRouter: () => ({ push: () => undefined }) }));
jest.mock("@/core/cache", () => ({ useOnline: () => true }));
jest.mock("@fogarr/core/client", () => ({
  useHousehold: () => ({ data: { id: "h1", type: mockType, status: "ACTIVE", permissions: [], member: { id: "m-ana" } } }),
  useMembers: () => ({ data: { items: [] } }),
}));
jest.mock("@fogarr/module-expenses/client/use-balances", () => ({
  useBalances: () => ({ data: mockBalances, isError: false, refetch: async () => undefined }),
}));
jest.mock("@fogarr/module-expenses/client/use-categories", () => ({ useCategories: () => ({ data: { items: [] } }) }));
jest.mock("@fogarr/module-expenses/client/use-expenses", () => ({
  useExpenses: (_householdId: string, input: { limit?: number }) => {
    mockLimits.push(input.limit);
    // El servidor podría devolver más de los pedidos: el widget corta en diez.
    const items = Array.from({ length: 12 }, (_, index) => ({
      id: `e${index + 1}`,
      description: `Gasto ${index + 1}`,
      amountCents: 1000,
      currency: "EUR",
      date: "2026-12-10",
      categoryId: null,
    }));
    return { data: { items }, isError: false, refetch: async () => undefined };
  },
}));
jest.mock("@fogarr/module-expenses/client/use-settlements", () => ({ usePendingSettlements: () => ({ data: { items: [] } }) }));
jest.mock("@fogarr/module-expenses/client/use-analytics", () => ({ useAnalyticsSummary: () => ({ data: undefined }) }));
jest.mock("../components/settlement-actions", () => ({ SettlementActions: () => null }));

function member(memberId: string, displayName: string, balanceCents: number, pending: { out?: number; in?: number } = {}, status: "ACTIVE" | "FORMER" = "ACTIVE"): MemberBalance {
  const pendingOutCents = pending.out ?? 0;
  const pendingInCents = pending.in ?? 0;
  return { memberId, displayName, status, hasAccount: true, balanceCents, pendingOutCents, pendingInCents, projectedCents: balanceCents + pendingOutCents - pendingInCents };
}

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider moduleMessages={{ es: [expensesEs], gl: [], en: [] }}>{children}</I18nProvider>;

/** Texto de un elemento, con los espacios duros de `Intl` normalizados. */
function textOf(testID: string): string {
  const flatten = (node: unknown): string => {
    if (node === null || node === undefined || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(flatten).join("");
    const children = (node as { props?: { children?: unknown }; children?: unknown }).props?.children ?? (node as { children?: unknown }).children;
    return flatten(children);
  };
  return flatten(screen.getByTestId(testID)).replace(/\s/g, " ");
}

beforeEach(() => {
  mockType = "HOME";
  mockLimits.length = 0;
});

describe("BalanceWidget (aplicación)", () => {
  it("RF-GAS-35 CA4, RF-GAS-56: con 40 € de deuda y un pago de 40 € pendiente dice «Debes 40,00 € · 40,00 € pendientes de confirmación»", async () => {
    mockBalances = { currency: "EUR", members: [member("m-ana", "Ana", -4000, { out: 4000 }), member("m-bea", "Bea", 4000, { in: 4000 })], plan: [], myDebts: [] };
    await render(<BalanceWidget widgetId="w" householdId="h1" title="Saldo" />, { wrapper });
    expect(textOf("widget-balance")).toBe("-40,00 €");
    expect(textOf("widget-balance-sentence")).toBe("Debes 40,00 € · 40,00 € pendientes de confirmación");
    expect(screen.queryByTestId("widget-balance-members")).toBeNull();
  });

  it("RF-GAS-56: con más de dos miembros, la lista de saldos con lo pendiente; sin las filas del plan proyectado", async () => {
    mockBalances = {
      currency: "EUR",
      members: [member("m-ana", "Ana", -5000, { out: 1000 }), member("m-bea", "Bea", 4000, { in: 1000 }), member("m-cris", "Cris", 1000, {}, "FORMER")],
      plan: [{ fromMemberId: "m-ana", toMemberId: "m-bea", amountCents: 3000 }],
      myDebts: [{ fromMemberId: "m-ana", toMemberId: "m-bea", amountCents: 3000 }],
    };
    await render(<BalanceWidget widgetId="w" householdId="h1" title="Saldo" />, { wrapper });
    expect(textOf("widget-balance-member-m-ana")).toBe("TúDebe 50,00 € · 10,00 € pendientes de confirmación");
    expect(textOf("widget-balance-member-m-bea")).toBe("BeaLe deben 40,00 € · 10,00 € por confirmar");
    expect(textOf("widget-balance-member-m-cris")).toBe("CrisLe deben 10,00 € · ya no está en el hogar");
    expect(screen.queryByText(/Pagas/)).toBeNull();
  });

  it("RF-GAS-56 CA2: en el hogar personal no se pinta", async () => {
    mockType = "PERSONAL";
    mockBalances = { currency: "EUR", members: [], plan: [], myDebts: [] };
    await render(<BalanceWidget widgetId="w" householdId="h1" title="Saldo" />, { wrapper });
    expect(screen.queryByTestId("widget-balance")).toBeNull();
  });
});

describe("RecentExpensesWidget (aplicación)", () => {
  it("RF-GAS-56 CA1: los diez últimos gastos, como en la web, sin liquidaciones pendientes", async () => {
    await render(<RecentExpensesWidget widgetId="w" householdId="h1" title="Últimos gastos" />, { wrapper });
    expect(RECENT_WIDGET_EXPENSES).toBe(10);
    expect(mockLimits.at(-1)).toBe(10);
    expect(screen.getByText("Gasto 10")).toBeTruthy();
    expect(screen.queryByText("Gasto 11")).toBeNull();
  });
});
