import type { ReactNode } from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import expensesEs from "@fogarr/module-expenses/i18n/es.json";
import { I18nProvider } from "@/core/i18n";
import type { ExpenseFormData } from "../data/hooks";
import { expense } from "../data/fixtures";
import { ExpenseForm } from "./expense-form";

// El formulario de verdad con sus reglas (dominio compartido); solo se sustituyen la cola y la
// mutación de edición, que aquí se espían.
const created: Array<{ input: Record<string, unknown>; label: unknown }> = [];
const updated: Array<Record<string, unknown>> = [];
jest.mock("../data/hooks", () => ({
  useExpenseCreate: () => ({
    available: true,
    create: async (input: Record<string, unknown>, label: unknown) => {
      created.push({ input, label });
    },
  }),
}));
jest.mock("@fogarr/module-expenses/client/use-expenses", () => ({
  useUpdateExpense: () => ({ isPending: false, mutate: (input: Record<string, unknown>) => updated.push(input) }),
}));

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider moduleMessages={{ es: [expensesEs], gl: [], en: [] }}>{children}</I18nProvider>;
const member = (id: string, displayName: string, isSelf = false) => ({ id, displayName, avatar: null, color: null, role: "MEMBER", status: "ACTIVE", hasAccount: true, isSelf, joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null });
const data = {
  household: { id: "h1", type: "SHARED", status: "ACTIVE", currency: "EUR", timezone: "Europe/Madrid", permissions: ["expenses.expense.create"], member: { id: "m-ana" } },
  members: [member("m-ana", "Ana", true), member("m-bea", "Bea")],
  categories: [{ id: "cat-other", key: "other", name: "Otros", emoji: "📦" }],
  tags: [],
  profiles: [
    { memberId: "m-ana", includeInDefaultSplit: true, defaultShares: 1 },
    { memberId: "m-bea", includeInDefaultSplit: true, defaultShares: 1 },
  ],
  defaultStrategy: "EQUAL",
} as unknown as ExpenseFormData;

async function fill(amount: string, description = "Cena") {
  await fireEvent.changeText(screen.getByTestId("expense-amount"), amount);
  await fireEvent.changeText(screen.getByTestId("expense-description"), description);
}

describe("formulario de gasto (aplicación)", () => {
  it("RF-GAS-12 CA1: con importes que no suman dice cuánto falta y no se guarda; cuadrado, el alta va a la cola en céntimos con su id", async () => {
    created.length = 0;
    const done = jest.fn();
    await render(<ExpenseForm householdId="h1" data={data} online={false} onDone={done} />, { wrapper });
    await fill("10,01");
    // A partes iguales la parte de cada uno se ve en vivo: el céntimo sobrante va al primero.
    expect(screen.getByTestId("split-part-m-ana")).toHaveTextContent(/5,01/);
    expect(screen.getByTestId("split-part-m-bea")).toHaveTextContent(/5,00/);

    await fireEvent.press(screen.getByTestId("split-strategy-CUSTOM"));
    await fireEvent.changeText(screen.getByTestId("split-value-m-ana"), "4");
    await fireEvent.changeText(screen.getByTestId("split-value-m-bea"), "5");
    expect(screen.getByTestId("split-message")).toHaveTextContent(/1,01/);
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(created).toEqual([]);
    expect(done).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByTestId("split-value-m-bea"), "6,01");
    expect(screen.queryByTestId("split-message")).toBeNull();
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(created).toHaveLength(1);
    expect(created[0]?.input).toMatchObject({
      description: "Cena",
      amountCents: 1001,
      categoryId: "cat-other",
      paidByMemberId: "m-ana",
      split: { strategy: "CUSTOM", participants: [{ memberId: "m-ana", value: 400 }, { memberId: "m-bea", value: 601 }] },
    });
    expect(typeof created[0]?.input["id"]).toBe("string");
    expect(done).toHaveBeenCalled();
  });

  it("RF-GAS-01: un importe con más de dos decimales o cero no se guarda", async () => {
    created.length = 0;
    await render(<ExpenseForm householdId="h1" data={data} online onDone={() => undefined} />, { wrapper });
    for (const amount of ["1,005", "0"]) {
      await fill(amount);
      await fireEvent.press(screen.getByTestId("expense-save"));
    }
    expect(created).toEqual([]);
    expect(screen.getByText(expensesEs.expenses.form.amountInvalid)).toBeTruthy();
  });

  it("RF-GAS-04 CA5 y RF-GAS-17: la edición lleva la versión cargada y, sin tocar el reparto, no lo envía; sin conexión no se puede", async () => {
    updated.length = 0;
    const current = expense({ id: "e1", amountCents: 1000, updatedAt: "2026-12-10T11:00:00.000Z" });
    const view = await render(<ExpenseForm householdId="h1" data={data} expense={current} online={false} onDone={() => undefined} />, { wrapper });
    expect(screen.getByTestId("expense-save")).toBeDisabled();
    await view.rerender(<ExpenseForm householdId="h1" data={data} expense={current} online onDone={() => undefined} />);
    await fireEvent.changeText(screen.getByTestId("expense-amount"), "12");
    // Vista previa: el servidor reaplicará la estrategia guardada al importe nuevo.
    expect(screen.getByTestId("split-part-m-ana")).toHaveTextContent(/6,00/);
    await fireEvent.press(screen.getByTestId("expense-save"));
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ householdId: "h1", expenseId: "e1", amountCents: 1200, expectedUpdatedAt: "2026-12-10T11:00:00.000Z" });
    expect(updated[0]).not.toHaveProperty("split");
  });
});
