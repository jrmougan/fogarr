import { describe, expect, it } from "vitest";
import { amountFromText, checkExpenseDraft, expenseCreateInput, expenseUpdateInput, fieldsFromScan, type ExpenseDraftFields } from "./expense-draft";
import { previewSplit } from "./split-draft";
import { MAX_AMOUNT_CENTS } from "./splits";

const TODAY = "2026-12-10";
const fields: ExpenseDraftFields = {
  description: "  Mercadona ",
  amountText: "24,92",
  date: TODAY,
  categoryId: "cat",
  paidByMemberId: "a",
  notes: "  ",
  tagIds: ["t1"],
};

describe("borrador de un gasto", () => {
  it("RF-GAS-01: el importe tecleado pasa a céntimos enteros sin coma flotante, mayor que cero y sin pasar del máximo", () => {
    expect(amountFromText("24,92")).toBe(2492);
    expect(amountFromText("0.1")).toBe(10);
    expect(amountFromText("1.005")).toBeNull();
    expect(amountFromText("0")).toBeNull();
    expect(amountFromText("-3")).toBeNull();
    expect(amountFromText("")).toBeNull();
    expect(amountFromText("doce")).toBeNull();
    expect(amountFromText("999999,99")).toBe(MAX_AMOUNT_CENTS);
    expect(amountFromText("1000000")).toBeNull();
  });

  it("RF-GAS-01 CA3 y RF-GAS-02 CA3: descripción, importe y fecha se comprueban con los códigos de la API", () => {
    expect(checkExpenseDraft(fields, { today: TODAY, split: null })).toEqual({ amountCents: 2492, problems: {}, valid: true });
    const bad = checkExpenseDraft({ ...fields, description: " ", amountText: "0", date: "2026-12-12", notes: "x".repeat(2001) }, { today: TODAY, split: null });
    expect(bad.valid).toBe(false);
    expect(bad.problems).toEqual({ description: "INVALID_DESCRIPTION", amount: "INVALID_AMOUNT", date: "INVALID_DATE", notes: "INVALID_NOTES" });
    // Mañana sí (un día de margen); pasado mañana, no.
    expect(checkExpenseDraft({ ...fields, date: "2026-12-11" }, { today: TODAY, split: null }).valid).toBe(true);
    expect(checkExpenseDraft({ ...fields, date: "11/12/2026" }, { today: TODAY, split: null }).problems.date).toBe("INVALID_DATE");
    expect(checkExpenseDraft({ ...fields, categoryId: "" }, { today: TODAY, split: null }).problems.category).toBe("INVALID_CATEGORY");
  });

  it("RF-GAS-12 CA1 y RF-GAS-13 CA1: un reparto que no suma no se puede guardar; sin importe, el problema es el importe", () => {
    const custom = { strategy: "CUSTOM" as const, participants: ["a", "b"], values: { a: "10", b: "10" } };
    expect(checkExpenseDraft(fields, { today: TODAY, split: previewSplit(2492, custom, ["a", "b"]) }).problems.split).toBe("SPLIT_SUM_MISMATCH");
    const exact = { ...custom, values: { a: "12,46", b: "12,46" } };
    expect(checkExpenseDraft(fields, { today: TODAY, split: previewSplit(2492, exact, ["a", "b"]) }).valid).toBe(true);
    const percent = { strategy: "PERCENT" as const, participants: ["a", "b"], values: { a: "50", b: "40" } };
    expect(checkExpenseDraft(fields, { today: TODAY, split: previewSplit(2492, percent, ["a", "b"]) }).problems.split).toBe("SPLIT_PERCENT_MISMATCH");
    const unreadable = { strategy: "CUSTOM" as const, participants: ["a"], values: { a: "doce" } };
    expect(checkExpenseDraft(fields, { today: TODAY, split: previewSplit(2492, unreadable, ["a"]) }).problems.split).toBe("SPLIT_INVALID");
    expect(checkExpenseDraft({ ...fields, amountText: "" }, { today: TODAY, split: previewSplit(null, custom, ["a", "b"]) }).problems).toEqual({ amount: "INVALID_AMOUNT" });
  });

  it("RF-GAS-26 CA4: una línea del ticket asignada a quien no participa es un problema del reparto, se envíe o no", () => {
    const lines = [{ totalCents: 1774 }, { totalCents: 718, assigneeMemberIds: ["b"] }];
    const exclusive = previewSplit(2492, { strategy: "EXCLUSIVE", participants: ["a"], values: {} }, ["a", "b"], lines);
    expect(checkExpenseDraft(fields, { today: TODAY, split: exclusive, lines }).problems.split).toBe("RECEIPT_ASSIGNEE_INVALID");
    // Edición sin tocar el reparto: cuentan los participantes guardados.
    expect(checkExpenseDraft(fields, { today: TODAY, split: null, lines, participantIds: ["a"] }).problems.split).toBe("RECEIPT_ASSIGNEE_INVALID");
    expect(checkExpenseDraft(fields, { today: TODAY, split: null, lines, participantIds: ["a", "b"] }).valid).toBe(true);
    // Sin importe tampoco se puede guardar con esas líneas.
    expect(checkExpenseDraft({ ...fields, amountText: "" }, { today: TODAY, split: null, lines, participantIds: ["a"] }).problems).toEqual({ amount: "INVALID_AMOUNT", split: "RECEIPT_ASSIGNEE_INVALID" });
    expect(checkExpenseDraft(fields, { today: TODAY, split: null, lines }).valid).toBe(true);
  });

  it("RF-GAS-01 CA6 y RF-GAS-04 CA5: el alta lleva el id de cliente y la edición, la versión cargada; el reparto solo si se envía", () => {
    const equal = previewSplit(2492, { strategy: "EQUAL", participants: ["a", "b"], values: {} }, ["a", "b"]);
    expect(expenseCreateInput(fields, { id: "id1", amountCents: 2492, split: equal.input })).toEqual({
      id: "id1",
      description: "Mercadona",
      amountCents: 2492,
      date: TODAY,
      categoryId: "cat",
      paidByMemberId: "a",
      notes: null,
      tagIds: ["t1"],
      split: { strategy: "EQUAL", participants: [{ memberId: "a" }, { memberId: "b" }] },
    });
    expect(expenseCreateInput(fields, { id: "id1", amountCents: 2492, split: null })).not.toHaveProperty("split");
    const update = expenseUpdateInput({ ...fields, notes: "con pan" }, { amountCents: 2492, split: null, expectedUpdatedAt: "2026-12-10T10:00:00.000Z" });
    expect(update).toMatchObject({ notes: "con pan", expectedUpdatedAt: "2026-12-10T10:00:00.000Z" });
    expect(update).not.toHaveProperty("split");
    expect(update).not.toHaveProperty("id");
  });
});

describe("datos de la compra en el borrador", () => {
  const purchase = { merchantName: " Súper ", merchantAddress: "", merchantTaxId: "", receiptNumber: "42", purchaseTime: "" };
  const body = { merchantName: "Súper", merchantAddress: null, merchantTaxId: null, receiptNumber: "42", purchaseTime: null };

  it("RF-GAS-01 CA8, RF-GAS-04 CA7: se envían enteros; vacíos, null; y un formulario que no los tiene no los envía", () => {
    expect(expenseCreateInput({ ...fields, purchase }, { id: "id1", amountCents: 1, split: null }).purchase).toEqual(body);
    const update = (draft: ExpenseDraftFields) => expenseUpdateInput(draft, { amountCents: 1, split: null, expectedUpdatedAt: "x" });
    expect(update({ ...fields, purchase: { ...purchase, merchantName: "", receiptNumber: "" } }).purchase).toBeNull();
    expect(update(fields)).not.toHaveProperty("purchase");
  });

  it("RF-GAS-24 CA2: la tienda leída pasa a ser el comercio solo si estaba vacío", () => {
    const scan = { totalCents: 0, linesTotalCents: 0, lines: [], date: null, suggestedCategoryId: null, store: "PACA" };
    const read = (merchantName: string) => fieldsFromScan({ ...fields, purchase: { ...purchase, merchantName } }, scan, { categoryIds: [] }).fields.purchase;
    expect(read("")).toEqual({ ...purchase, merchantName: "PACA" });
    expect(read("Otro")).toEqual({ ...purchase, merchantName: "Otro" });
  });
});

describe("«Usar estos datos» sobre el borrador", () => {
  const scan = {
    totalCents: 1500,
    linesTotalCents: 1425,
    lines: [{ description: "ANCHOAS", quantity: "1", unitPriceCents: 1425, totalCents: 1425 }],
    date: "2026-12-07",
    suggestedCategoryId: "cat-food",
    store: "ULTRAMARINOS PACA",
  };
  const empty: ExpenseDraftFields = { ...fields, description: "", amountText: "" };

  it("RF-GAS-24 CA2, RF-GAS-25 CA2: pone el total impreso, la fecha, la categoría del hogar y, si estaba vacía, la descripción", () => {
    const change = fieldsFromScan(empty, scan, { categoryIds: ["cat", "cat-food"] });
    expect(change.fields).toMatchObject({ amountText: "15,00", date: "2026-12-07", categoryId: "cat-food", description: "ULTRAMARINOS PACA", paidByMemberId: "a", tagIds: ["t1"] });
    expect(change).toMatchObject({ followLines: false, autoCategory: true });
    expect(fieldsFromScan(empty, scan, { categoryIds: ["cat"], decimalSeparator: "." }).fields.amountText).toBe("15.00");
  });

  it("RF-GAS-24 CA2: no pisa la descripción tecleada, ignora una categoría ajena y deja lo que la lectura no trae", () => {
    const change = fieldsFromScan(fields, { ...scan, totalCents: 0, linesTotalCents: 0, lines: [], date: null, suggestedCategoryId: "cat-otro-hogar", store: null }, { categoryIds: ["cat"] });
    expect(change.fields).toEqual(fields);
    expect(change).toMatchObject({ followLines: false, autoCategory: false });
  });
});
