// Datos de prueba de Gastos para las pruebas de la aplicación (solo los usan los `*.test.ts*`).
import type { Expense, ExpenseListOutput, Settlement } from "@fogarr/module-expenses/domain/types";

export const H = "h1";
export const T0 = "2026-12-10T09:00:00.000Z";

export function expense(overrides: Partial<Expense> & { id: string }): Expense {
  return {
    description: `Gasto ${overrides.id}`,
    amountCents: 1000,
    currency: "EUR",
    date: "2026-12-10",
    categoryId: "cat-other",
    paidByMemberId: "m-ana",
    splitStrategy: "EQUAL",
    splits: [
      { memberId: "m-ana", amountCents: 500, inputValue: null },
      { memberId: "m-bea", amountCents: 500, inputValue: null },
    ],
    createdAt: T0,
    createdByMemberId: "m-ana",
    notes: null,
    tags: [],
    splitSummary: "A partes iguales entre 2",
    updatedAt: T0,
    ...overrides,
  };
}

export function page(items: Expense[], nextCursor: string | null = null): ExpenseListOutput {
  return { items, nextCursor, summary: { count: items.length, totalCents: items.reduce((sum, item) => sum + item.amountCents, 0) } };
}

export function settlement(overrides: Partial<Settlement> & { id: string }): Settlement {
  return {
    fromMemberId: "m-bea",
    toMemberId: "m-ana",
    amountCents: 500,
    currency: "EUR",
    date: "2026-12-10",
    method: "CASH",
    note: null,
    status: "PENDING",
    createdByMemberId: "m-bea",
    createdAt: T0,
    updatedAt: T0,
    resolvedByMemberId: null,
    resolvedAt: null,
    rejectionReason: null,
    can: { update: false, confirm: false, reject: false, cancel: false, void: false },
    ...overrides,
  };
}
