import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Expense } from "@fogarr/module-expenses/domain/types";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { ExpenseDetailPage } from "./expense-detail-page";

// Pagar un gasto concreto desde su detalle (RF-GAS-79), con los hooks y los textos de verdad.

const BASE = "/api/v1/households/h1";
const PERMISSIONS = ["expenses.expense.read", "expenses.balance.read", "expenses.settlement.read", "expenses.settlement.create"];
const NAMES: Record<string, string> = { ana: "Ana", dani: "Dani" };
const plain = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");

interface Options {
  me?: string;
  debt?: number;
  paid?: number;
  pending?: number;
}

async function show({ me = "ana", debt = 44800, paid = 0, pending = 0 }: Options) {
  const writes: unknown[] = [];
  const household: HouseholdView = { id: "h1", name: "Casa", type: "HOME", status: "ACTIVE", timezone: "Europe/Madrid", icon: null, member: { id: me, displayName: me, role: "MEMBER" }, modules: ["expenses"], permissions: PERMISSIONS };
  const expense = {
    id: "e1", description: "Alquiler", amountCents: 70646, currency: "EUR", date: "2027-01-01", categoryId: "c1", paidByMemberId: "ana", createdByMemberId: "ana", splitStrategy: "EQUAL", splitSummary: "A partes iguales entre 2",
    splits: [{ memberId: "ana", amountCents: 35323, inputValue: null }, { memberId: "dani", amountCents: 35323, inputValue: null }],
    payments: [{ memberId: "dani", shareCents: 35323, paidCents: paid, pendingCents: pending }],
    notes: null, tags: [], createdAt: "2027-01-01T10:00:00.000Z", updatedAt: "2027-01-01T10:00:00.000Z",
  } as unknown as Expense;
  const member = (id: string, balanceCents: number) => ({ memberId: id, displayName: NAMES[id], status: "ACTIVE", hasAccount: true, balanceCents, pendingOutCents: 0, pendingInCents: 0, projectedCents: balanceCents });
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname.replace(BASE, "");
    if (request.method === "POST") {
      writes.push(await request.json());
      return Response.json({ message: "no" }, { status: 500 });
    }
    if (path === "") return Response.json({ ...household, currency: "EUR", locale: "es", modules: [] });
    if (path === "/members") return Response.json({ items: ["ana", "dani"].map((id) => ({ id, displayName: NAMES[id], avatar: null, color: null, role: "MEMBER", status: "ACTIVE", hasAccount: true, isSelf: id === me, joinedAt: "2026-01-01T00:00:00.000Z", leftAt: null })), nextCursor: null });
    if (path === "/expenses/balances") return Response.json({ currency: "EUR", members: [member("ana", debt), member("dani", -debt)], plan: [], myDebts: [] });
    if (path === "/expenses/settings") return Response.json({ defaultSplitStrategy: "EQUAL", settlementMethods: ["BIZUM"] });
    if (path === "/expenses/expenses/e1") return Response.json(expense);
    return Response.json({ items: [], nextCursor: null });
  };
  const page = () => <ExpenseDetailPage household={household} registry={webRegistry} expenseId="e1" onRemoved={() => undefined} />;
  const router = createRouter({ routeTree: createRootRoute({ component: page }), history: createMemoryHistory({ initialEntries: ["/"] }) });
  await renderWithApp(<RouterProvider router={router as never} />, { fetch });
  const splits = await screen.findByTestId("expense-splits");
  return { writes, splits };
}

describe("pagar un gasto concreto", () => {
  it("RF-GAS-79 CA1: «Me han pagado» propone la parte, fija a las dos personas y envía el gasto", async () => {
    const { writes, splits } = await show({});
    expect(within(splits).queryByText("Pagado")).toBeNull();
    fireEvent.click(await within(splits).findByRole("button", { name: "Me han pagado" }));
    const form = await screen.findByTestId("settlement-form");
    expect(plain(within(form).getByTestId("settlement-for-expense").textContent)).toBe("Se paga «Alquiler» Dani debe ahora 448,00 € en total. Comprueba que este gasto no esté ya en un pago general o compensado con otro.");
    expect((within(form).getByLabelText(/^Importe/) as HTMLInputElement).value).toBe("353,23");
    for (const label of ["Quién paga", "Quién cobra"]) expect((within(form).getByLabelText(label) as HTMLSelectElement).disabled).toBe(true);
    expect(within(form).queryByTestId("settlement-over-debt")).toBeNull();
    const save = screen.getByRole("button", { name: "Registrar pago", hidden: true });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ fromMemberId: "dani", toMemberId: "ana", amountCents: 35323, expenseId: "e1" });
  });

  it("RF-GAS-79 CA1 y CA2: quien debe ve lo ya pagado y «Pagar mi parte» por lo que debe en total si es menos que su parte; por encima, se avisa", async () => {
    const { splits } = await show({ me: "dani", paid: 10000, pending: 5000, debt: 15000 });
    expect(plain(within(splits).getByTestId("expense-payment-state").textContent)).toBe("100,00 € en pagos de este gasto · 50,00 € por confirmar Ver en Saldos");
    fireEvent.click(await within(splits).findByRole("button", { name: "Pagar mi parte" }));
    const form = await screen.findByTestId("settlement-form");
    const amount = within(form).getByLabelText(/^Importe/) as HTMLInputElement;
    expect(amount.value).toBe("150,00");
    expect(within(form).queryByTestId("settlement-over-debt")).toBeNull();
    fireEvent.change(amount, { target: { value: "203,23" } });
    expect(plain(within(form).getByTestId("settlement-over-debt").textContent)).toBe("Es más de lo que debes ahora (150,00 €): el saldo pasará a tu favor.");
  });

  it("RF-GAS-79 CA2 y CA5: pagado del todo no ofrece pagar; sin deuda en total, tampoco, y no dice «sin pagar»", async () => {
    const { splits } = await show({ paid: 35323 });
    expect(within(splits).getByTestId("expense-payment-state").textContent).toBe("Pagado");
    expect(within(splits).queryByRole("button")).toBeNull();
  });

  it("RF-GAS-79 CA2: si el gasto bajó después de pagarlo, se dice cuánto hay de más", async () => {
    const { splits } = await show({ paid: 40646, debt: 0 });
    expect(plain(within(splits).getByTestId("expense-payment-state").textContent)).toBe("Pagado, con 53,23 € de más");
  });

  it("RF-GAS-79 CA5: a quien no debe nada en total no se le ofrece pagar un gasto sin pagos enlazados", async () => {
    const { splits } = await show({ debt: 0 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(within(splits).queryByTestId("expense-payment")).toBeNull();
  });
});
