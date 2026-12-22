import { describe, expect, it } from "vitest";
import type { TaxPaymentDetail } from "../contract/schemas";
import { paymentInput, paymentProblem } from "./use-payment-form";
import { newTaxDraft, taxCreateInput, taxProblem, taxToDraft, taxUpdateInput, type TaxDraft } from "./use-tax-form";

const TODAY = "2026-12-21";
const draft = (patch: Partial<TaxDraft> = {}): TaxDraft => ({ ...newTaxDraft(TODAY), ...patch });
const tax: TaxPaymentDetail = { id: "t1", vehicleId: "v1", year: 2026, amountCents: 12_000, isAmountEstimated: false, dueDate: "2026-05-31", paidOn: "2026-05-02", municipality: null, notes: null, receiptAttachmentIds: [], createdByMemberId: "m1", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", canUpdate: true, canDelete: true, cost: null, warnings: [] };
const COST = { paidByMemberId: "m1", createExpense: true };

describe("formulario del impuesto", () => {
  it("RF-VEH-25 (formulario): pendiente, el importe es opcional y no lleva coste", () => {
    expect(taxProblem(draft(), TODAY)).toBeNull();
    expect(taxProblem(draft({ year: "26" }), TODAY)).toBe("year");
    expect(taxProblem(draft({ dueDate: "2027-02-31" }), TODAY)).toBe("dueDate");
    expect(taxCreateInput(draft({ amount: "120" }), COST)).toEqual({ year: 2026, dueDate: null, municipality: null, notes: null, amountCents: 12_000 });
  });

  it("RF-VEH-25 (formulario): pagado, pide importe y una fecha que no sea futura", () => {
    expect(taxProblem(draft({ isPaid: true }), TODAY)).toBe("amount");
    expect(taxProblem(draft({ isPaid: true, amount: "120", paidOn: "2026-12-22" }), TODAY)).toBe("paidOn");
    expect(taxCreateInput(draft({ isPaid: true, amount: "120" }), COST)).toMatchObject({ paidOn: TODAY, amountCents: 12_000, cost: COST });
  });

  it("RF-VEH-25 (formulario): editar manda solo lo que cambia, sin repetir el pago", () => {
    expect(taxUpdateInput(taxToDraft(tax), tax)).toEqual({});
    expect(taxUpdateInput({ ...taxToDraft(tax), paidOn: "2026-05-03", municipality: "Lugo" }, tax)).toEqual({ paidOn: "2026-05-03", municipality: "Lugo" });
  });

  it("RF-VEH-25 b (formulario): el pago no puede ser futuro ni ir sin importe; cero vale", () => {
    expect(paymentProblem({ paidOn: "2026-12-22", amount: "1" }, TODAY)).toBe("paidOn");
    expect(paymentProblem({ paidOn: "2026-11-30", amount: "1" }, TODAY, "2026-12-01")).toBe("paidOn");
    expect(paymentProblem({ paidOn: TODAY, amount: "" }, TODAY)).toBe("amount");
    expect(paymentProblem({ paidOn: TODAY, amount: "0" }, TODAY)).toBeNull();
    expect(paymentInput({ paidOn: TODAY, amount: "12,5" }, COST)).toEqual({ paidOn: TODAY, amountCents: 1_250, cost: COST });
  });
});
