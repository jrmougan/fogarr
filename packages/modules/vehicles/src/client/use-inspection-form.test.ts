import { describe, expect, it } from "vitest";
import type { InspectionDetail } from "../contract/schemas";
import { inspectionCreateInput, inspectionProblem, inspectionToDraft, inspectionUpdateInput, newInspectionDraft, proposedDates, type InspectionDraft } from "./use-inspection-form";

const TODAY = "2026-12-21";
const CAR = { type: "CAR", firstRegistrationDate: "2020-05-10", nextInspectionDate: null };
const draft = (patch: Partial<InspectionDraft> = {}): InspectionDraft => ({ ...newInspectionDraft(TODAY), ...patch });
const inspection: InspectionDetail = {
  id: "i1",
  vehicleId: "v1",
  inspectionDate: "2026-05-08",
  result: "FAVORABLE",
  validUntilDate: "2028-05-08",
  recheckByDate: null,
  isPendingRecheck: false,
  stationContactId: null,
  stationContact: null,
  reportNumber: null,
  odometerKm: 60_000,
  defects: null,
  amountCents: null,
  documentAttachmentIds: [],
  createdByMemberId: "m1",
  createdAt: "2026-05-08T10:00:00.000Z",
  updatedAt: "2026-05-08T10:00:00.000Z",
  canUpdate: true,
  canDelete: true,
  cost: null,
  warnings: [],
};

describe("formulario de una inspección", () => {
  it("RF-VEH-21 b: propone «válida hasta» según el perfil; sin regla o sin matriculación, nada", () => {
    expect(proposedDates("ES", CAR, "2026-12-21", TODAY).validUntilDate).toBe("2028-12-21");
    expect(proposedDates("ES", { ...CAR, firstRegistrationDate: null }, TODAY, TODAY).validUntilDate).toBe("");
    expect(proposedDates("GENERIC", CAR, TODAY, TODAY)).toEqual({ validUntilDate: "", recheckByDate: "" });
    // Suspender otra vez no alarga el plazo, que corre desde la primera (art. 11.2); agotado, empieza otro.
    const pendingRecheck = { inspectionDate: "2026-11-02", recheckByDate: "2027-01-02" };
    expect(proposedDates("ES", { ...CAR, pendingRecheck }, "2026-12-17", TODAY).recheckByDate).toBe("2027-01-02");
    expect(proposedDates("ES", { ...CAR, pendingRecheck }, "2027-01-02", TODAY).recheckByDate).toBe("2027-03-02");
    expect(proposedDates("ES", { ...CAR, pendingRecheck }, "2026-10-01", TODAY).recheckByDate).toBe("2026-12-01");
    expect(proposedDates("ES", CAR, "", TODAY)).toEqual({ validUntilDate: "", recheckByDate: "" });
  });

  it("RF-VEH-22 (formulario): el plazo para repetirla son dos meses en España, sin pasarse de mes", () => {
    expect(proposedDates("ES", CAR, "2026-12-31", "2026-12-31").recheckByDate).toBe("2027-02-28");
  });

  it("RF-VEH-21 y RF-VEH-22: solo se envía la fecha que corresponde al resultado", () => {
    const dates = { validUntilDate: "2028-12-21", recheckByDate: "2027-02-21" };
    expect(inspectionCreateInput(draft(dates))).toMatchObject({ validUntilDate: "2028-12-21", recheckByDate: null });
    expect(inspectionCreateInput(draft({ ...dates, result: "NEGATIVE", odometer: "61.300", amount: "42" }), { paidByMemberId: "m1", createExpense: false })).toEqual({
      inspectionDate: TODAY,
      result: "NEGATIVE",
      validUntilDate: null,
      recheckByDate: "2027-02-21",
      stationContactId: null,
      reportNumber: null,
      odometerKm: 61_300,
      defects: null,
      amountCents: 4_200,
      cost: { paidByMemberId: "m1", createExpense: false },
    });
  });

  it("RF-VEH-21 (formulario): ni futura ni con un plazo anterior; la fecha que no aplica no estorba", () => {
    expect(inspectionProblem(draft(), TODAY)).toBeNull();
    expect(inspectionProblem(draft({ inspectionDate: "2026-12-22" }), TODAY)).toBe("inspectionDate");
    expect(inspectionProblem(draft({ validUntilDate: TODAY }), TODAY)).toBe("validUntilDate");
    expect(inspectionProblem(draft({ result: "UNFAVORABLE", validUntilDate: TODAY, recheckByDate: "2020-01-01" }), TODAY)).toBe("recheckByDate");
    expect(inspectionProblem(draft({ odometer: "x" }), TODAY)).toBe("odometer");
    expect(inspectionProblem(draft({ amount: "-1" }), TODAY)).toBe("amount");
  });

  it("RF-VEH-21 (edición): solo envía lo que cambia; al pasar a desfavorable deja de valer", () => {
    const saved = inspectionToDraft(inspection);
    expect(inspectionUpdateInput(saved, inspection)).toEqual({});
    expect(inspectionUpdateInput({ ...saved, result: "UNFAVORABLE", recheckByDate: "2026-07-08" }, inspection)).toEqual({ result: "UNFAVORABLE", validUntilDate: null, recheckByDate: "2026-07-08" });
  });
});
