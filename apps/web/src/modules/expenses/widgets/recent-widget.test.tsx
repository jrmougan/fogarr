import { screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/testing/render";
import { RECENT_WIDGET_EXPENSES, RecentExpensesWidget } from "./recent-widget";

// «Recientes» de la web con los textos de verdad; los gastos son los que devolvería
// `expenses.expenses.list` por el hook compartido, que aquí anota el límite que se le pide.
const mocks = vi.hoisted(() => ({ limits: [] as Array<number | undefined> }));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@fogarr/module-expenses/client/use-expenses", () => ({
  useExpenses: (_householdId: string, input: { limit?: number }) => {
    mocks.limits.push(input.limit);
    // El servidor podría devolver más de los pedidos: el widget corta en diez.
    const items = Array.from({ length: 12 }, (_, index) => ({
      id: `e${index + 1}`,
      description: `Gasto ${index + 1}`,
      amountCents: 1000 + index,
      currency: "EUR",
      date: "2026-12-10",
    }));
    return { isPending: false, isError: false, data: { items }, refetch: async () => undefined };
  },
}));

describe("RecentExpensesWidget (web)", () => {
  it("RF-GAS-56 CA1: los diez últimos gastos, sin liquidaciones pendientes (están en «Pagos por confirmar»)", async () => {
    await renderWithApp(<RecentExpensesWidget widgetId="w" householdId="h1" title="Últimos gastos" />);
    expect(RECENT_WIDGET_EXPENSES).toBe(10);
    expect(mocks.limits.at(-1)).toBe(10);
    const items = within(screen.getByTestId("widget-recent")).getAllByRole("listitem");
    expect(items).toHaveLength(10);
    expect(items[0]?.textContent).toContain("Gasto 1");
    expect(screen.queryByText("Gasto 11")).toBeNull();
  });
});
