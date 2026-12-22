import { describe, expect, it } from "vitest";
import type { Issue } from "../domain/types";
import { issueCreateInput, issueProblem, issueToDraft, issueUpdateInput, newIssueDraft, type IssueDraft } from "./use-issue-form";

const TODAY = "2026-12-21";
const draft = (patch: Partial<IssueDraft> = {}): IssueDraft => ({ ...newIssueDraft(TODAY), title: "Faro", ...patch });
const issue: Issue = { id: "a1", vehicleId: "v1", title: "Faro", description: null, occurredDate: "2026-12-10", odometerKm: 61_000, severity: "HIGH", status: "RESOLVED", resolvedDate: "2026-12-12", repairs: [], photoAttachmentIds: [], createdByMemberId: "m1", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", canUpdate: true, canDelete: true };

describe("formulario de una avería", () => {
  it("RF-VEH-18 (formulario): pide qué pasa y una fecha que no sea futura", () => {
    expect(issueProblem(draft(), TODAY)).toBeNull();
    expect(issueProblem(draft({ title: "  " }), TODAY)).toBe("title");
    expect(issueProblem(draft({ occurredDate: "2026-12-22" }), TODAY)).toBe("occurredDate");
    expect(issueProblem(draft({ odometer: "12,5" }), TODAY)).toBe("odometer");
    expect(issueCreateInput("c1", draft({ odometer: "61.300" }))).toEqual({ id: "c1", title: "Faro", severity: "MEDIUM", occurredDate: TODAY, odometerKm: 61_300, description: null });
  });

  it("RF-VEH-18 (formulario): la fecha de resolución solo se revisa y se manda en una resuelta", () => {
    const edited = { ...issueToDraft(issue), resolvedDate: "2026-12-09" };
    expect(issueProblem(edited, TODAY, true)).toBe("resolvedDate");
    expect(issueProblem(edited, TODAY)).toBeNull();
    expect(issueUpdateInput({ ...edited, resolvedDate: "2026-12-11" }, issue)).toEqual({ resolvedDate: "2026-12-11" });
    expect(issueUpdateInput({ ...issueToDraft(issue), title: "Faro roto", resolvedDate: "2026-12-11" }, { ...issue, status: "OPEN", resolvedDate: null })).toEqual({ title: "Faro roto" });
  });

  it("RF-VEH-18 (formulario): sin cambios no manda nada, tampoco con una gravedad que no conoce", () => {
    expect(issueUpdateInput(issueToDraft(issue), issue)).toEqual({});
    const unknown = { ...issue, severity: "CATASTROPHIC" };
    expect(issueUpdateInput(issueToDraft(unknown), unknown)).toEqual({});
  });
});
