import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useExpenseDraft, type ExpenseDraftLines } from "@fogarr/module-expenses/client/use-expense-draft";
import { useExpenseFormKey } from "@fogarr/module-expenses/client/use-expenses";
import type { ExpenseDraftFields } from "@fogarr/module-expenses/domain/expense-draft";
import type { ReceiptScan } from "@fogarr/module-expenses/domain/types";

// Hooks compartidos del formulario de un gasto (docs/spec/02-gastos.md, §10.2 punto 4):
// `useExpenseDraft` y `useExpenseFormKey` son los mismos en la web y en la aplicación.

const FIELDS: ExpenseDraftFields = { description: "", amountText: "", date: "2026-12-10", categoryId: "cat", paidByMemberId: "m-ana", notes: "", tagIds: [] };
const NO_LINES: ExpenseDraftLines = { count: 0, totalCents: 0, dirty: false };

const scan = (overrides: Partial<ReceiptScan>): ReceiptScan =>
  ({
    id: "scan-1",
    attachmentId: "att-1",
    status: "SUCCEEDED",
    failureCode: null,
    provider: "openai-compatible",
    model: "falso",
    store: "ULTRAMARINOS PACA",
    date: "2026-12-07",
    suggestedCategoryId: "cat-food",
    lines: [{ description: "ANCHOAS", quantity: "1", unitPriceCents: 1425, totalCents: 1425 }],
    totalCents: 1425,
    linesTotalCents: 1425,
    mismatchCents: 0,
    createdAt: "2026-12-10T10:00:00.000Z",
    ...overrides,
  }) as ReceiptScan;

function renderDraft(lines: ExpenseDraftLines = NO_LINES, followLines = true) {
  return renderHook((props: { lines: ExpenseDraftLines }) => useExpenseDraft(() => FIELDS, { followLines, lines: props.lines, decimalSeparator: "," }), { initialProps: { lines } });
}

describe("useExpenseDraft", () => {
  it("RF-GAS-25 CA2: mientras no se teclee otro importe, el importe sigue a la suma de líneas cuando cambia el desglose", () => {
    const { result, rerender } = renderDraft();
    expect(result.current.fields.amountText).toBe("");
    rerender({ lines: { count: 2, totalCents: 1545, dirty: true } });
    expect(result.current.fields.amountText).toBe("15,45");
    rerender({ lines: { count: 2, totalCents: 1600, dirty: true } });
    expect(result.current.fields.amountText).toBe("16,00");
  });

  it("RF-GAS-27: si el usuario teclea el importe, deja de seguir a las líneas; «Usar la suma de líneas» vuelve a seguirlas", () => {
    const { result, rerender } = renderDraft({ count: 1, totalCents: 1000, dirty: true });
    expect(result.current.fields.amountText).toBe("10,00");
    act(() => result.current.typeAmount("12,00"));
    rerender({ lines: { count: 1, totalCents: 1100, dirty: true } });
    expect(result.current.fields.amountText).toBe("12,00");
    act(() => result.current.followLinesTotal());
    expect(result.current.fields.amountText).toBe("11,00");
    rerender({ lines: { count: 1, totalCents: 1200, dirty: true } });
    expect(result.current.fields.amountText).toBe("12,00");
  });

  it("RF-GAS-25 CA2, RF-GAS-24 CA2: «Usar estos datos» pone el total impreso y, si no cuadra con las líneas, el importe deja de seguirlas", () => {
    const { result, rerender } = renderDraft();
    let auto = false;
    act(() => {
      auto = result.current.applyScan(scan({ totalCents: 1500, mismatchCents: 75 }), ["cat", "cat-food"]).autoCategory;
    });
    expect(auto).toBe(true);
    expect(result.current.fields).toMatchObject({ amountText: "15,00", description: "ULTRAMARINOS PACA", date: "2026-12-07", categoryId: "cat-food" });
    // La pantalla pone las líneas leídas; corregir una no mueve el total impreso.
    rerender({ lines: { count: 1, totalCents: 1450, dirty: true } });
    expect(result.current.fields.amountText).toBe("15,00");
  });

  it("RF-GAS-25 CA2: una lectura sin total impreso propone la suma de líneas y la sigue", () => {
    const { result, rerender } = renderDraft();
    act(() => void result.current.applyScan(scan({ totalCents: 0, linesTotalCents: 1425 }), ["cat"]));
    expect(result.current.fields.amountText).toBe("14,25");
    rerender({ lines: { count: 1, totalCents: 1450, dirty: true } });
    expect(result.current.fields.amountText).toBe("14,50");
  });

  it("RF-GAS-01: `set` y `update` cambian los campos sin tocar el resto", () => {
    const { result } = renderDraft();
    act(() => result.current.set("description", "Cena"));
    act(() => result.current.update((current) => ({ tagIds: [...current.tagIds, "t1"] })));
    act(() => result.current.update((current) => ({ tagIds: [...current.tagIds, "t2"] })));
    expect(result.current.fields).toMatchObject({ description: "Cena", tagIds: ["t1", "t2"], categoryId: "cat" });
  });
});

describe("useExpenseFormKey", () => {
  it("RF-GAS-04 CA5: la clave no cambia hasta «Volver a cargar», y entonces cambia con la versión leída", async () => {
    let version = "v1";
    const refetch = () => Promise.resolve({ data: { updatedAt: version } });
    const { result } = renderHook(() => useExpenseFormKey(refetch));
    const opened = result.current.key;
    version = "v2";
    expect(result.current.key).toBe(opened);
    await act(async () => {
      result.current.reload();
      await Promise.resolve();
    });
    expect(result.current.key).not.toBe(opened);
    expect(result.current.key).toContain("v2");
    const second = result.current.key;
    // Volver a cargar otra vez, aunque la versión no cambie, monta el formulario de nuevo.
    await act(async () => {
      result.current.reload();
      await Promise.resolve();
    });
    expect(result.current.key).not.toBe(second);
  });
});
