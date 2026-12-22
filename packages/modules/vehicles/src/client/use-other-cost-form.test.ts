import { describe, expect, it } from "vitest";
import type { OtherCostDetail } from "../contract/schemas";
import { newOtherCostDraft, otherCostCreateInput, otherCostProblem, otherCostToDraft, otherCostUpdateInput, type OtherCostDraft } from "./use-other-cost-form";

const TODAY = "2026-12-21";
const draft = (patch: Partial<OtherCostDraft> = {}): OtherCostDraft => ({ ...newOtherCostDraft(TODAY), description: "Peaje", amount: "4,50", ...patch });
const record: OtherCostDetail = { id: "o1", vehicleId: "v1", kind: "TOLL", costDate: "2026-12-01", description: "AP-9", amountCents: 450, odometerKm: null, receiptAttachmentIds: [], createdByMemberId: "m1", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", canUpdate: true, canDelete: true, cost: null, warnings: [] };

describe("formulario de otro coste", () => {
  it("RF-VEH-29 (formulario): pide descripción, importe y una fecha que no sea futura", () => {
    expect(otherCostProblem(draft(), TODAY)).toBeNull();
    expect(otherCostProblem(draft({ description: " " }), TODAY)).toBe("description");
    expect(otherCostProblem(draft({ amount: "" }), TODAY)).toBe("amount");
    expect(otherCostProblem(draft({ costDate: "2026-12-22" }), TODAY)).toBe("costDate");
    expect(otherCostCreateInput(draft({ odometer: "61.300" }))).toEqual({ kind: "PARKING", costDate: TODAY, description: "Peaje", odometerKm: 61_300, amountCents: 450 });
  });

  it("RF-VEH-29 (formulario): editar manda solo lo que cambia", () => {
    expect(otherCostUpdateInput(otherCostToDraft(record), record)).toEqual({});
    expect(otherCostUpdateInput({ ...otherCostToDraft(record), amount: "5" }, record)).toEqual({ amountCents: 500 });
  });
});
