import { describe, expect, it } from "vitest";
import type { FineDetail } from "../contract/schemas";
import { fineCreateInput, fineProblem, fineToDraft, fineUpdateInput, newFineDraft, proposedReduction, type FineDraft } from "./use-fine-form";

const TODAY = "2026-12-21";
const draft = (patch: Partial<FineDraft> = {}): FineDraft => ({ ...newFineDraft(TODAY), offenseDate: "2026-12-01", description: "Velocidad", fullAmount: "100", ...patch });
const fine: FineDetail = {
  id: "f1", vehicleId: "v1", offenseDate: "2026-12-01", notifiedOn: "2026-12-10", authority: null, referenceNumber: null, description: "Velocidad", location: null, fullAmountCents: 10_000, reducedAmountCents: 5_000, reducedUntilDate: "2026-12-30",
  pointsDeducted: 2, driverMemberId: null, status: "PAID", paidOn: "2026-12-15", amountCents: 5_000, notes: null, documentAttachmentIds: [], createdByMemberId: "m1", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", canUpdate: true, canDelete: true, cost: null, warnings: [],
};

describe("formulario de una multa", () => {
  it("RF-VEH-27 a (formulario): propone el pronto pago en España; sin regla o sin notificar, nada", () => {
    expect(proposedReduction("ES", { notifiedOn: "2026-12-10", fullAmount: "100" })).toEqual({ reducedAmount: "50,00", reducedUntilDate: "2026-12-30" });
    expect(proposedReduction("ES", { notifiedOn: "2026-12-10", fullAmount: "" })).toEqual({ reducedAmount: "", reducedUntilDate: "2026-12-30" });
    const none = { reducedAmount: "", reducedUntilDate: "" };
    expect(proposedReduction("ES", { notifiedOn: "", fullAmount: "100" })).toEqual(none);
    expect(proposedReduction("GENERIC", { notifiedOn: "2026-12-10", fullAmount: "100" })).toEqual(none);
  });

  it("RF-VEH-27 (formulario): revisa fechas, pronto pago y puntos", () => {
    expect(fineProblem(draft(), TODAY)).toBeNull();
    expect(fineProblem(draft({ offenseDate: "2026-12-22" }), TODAY)).toBe("offenseDate");
    expect(fineProblem(draft({ fullAmount: "" }), TODAY)).toBe("fullAmount");
    expect(fineProblem(draft({ notifiedOn: "2026-11-30" }), TODAY)).toBe("notifiedOn");
    expect(fineProblem(draft({ reducedAmount: "101", reducedUntilDate: "2026-12-30" }), TODAY)).toBe("reducedAmount");
    // Sin plazo, un importe reducido no se aplicaría nunca.
    expect(fineProblem(draft({ reducedAmount: "50" }), TODAY)).toBe("reducedUntilDate");
    expect(fineProblem(draft({ reducedUntilDate: "2026-12-30" }), TODAY)).toBeNull();
    expect(fineProblem(draft({ notifiedOn: "2026-12-10", reducedUntilDate: "2026-12-09" }), TODAY)).toBe("reducedUntilDate");
    expect(fineProblem(draft({ points: "13" }), TODAY)).toBe("points");
    expect(fineCreateInput(draft({ points: "3" }))).toMatchObject({ pointsDeducted: 3, reducedAmountCents: null, reducedUntilDate: null });
  });

  it("RF-VEH-27 c (formulario): el pago solo se corrige en una pagada", () => {
    const edited = { ...fineToDraft(fine), paidOn: "2026-12-16", paidAmount: "100" };
    expect(fineUpdateInput(fineToDraft(fine), fine)).toEqual({});
    expect(fineUpdateInput(edited, fine)).toEqual({ paidOn: "2026-12-16", amountCents: 10_000 });
    expect(fineUpdateInput({ ...edited, location: "A-6" }, { ...fine, status: "PENDING", paidOn: null, amountCents: null })).toEqual({ location: "A-6" });
    expect(fineProblem({ ...edited, paidOn: "2026-12-22" }, TODAY, true)).toBe("paidOn");
    expect(fineProblem({ ...edited, paidOn: "2026-11-30" }, TODAY, true)).toBe("paidOn");
    expect(fineProblem({ ...edited, paidAmount: "" }, TODAY, true)).toBe("paidAmount");
  });
});
