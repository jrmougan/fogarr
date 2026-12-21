import { describe, expect, it } from "vitest";
import { cancelByDate, contractDetailFields, contractExpiresSoon, nextRenewalDate } from "./contracts";
import { canTransitionIssue, isUnresolvedIssue, nextIssueStatuses } from "./issues";
import { contractDetailsSchema, MAINTENANCE_CONTRACT_KINDS, MAINTENANCE_ISSUE_STATUSES } from "./types";

describe("contratos", () => {
  it("RF-MAN-46 (a): la fecha límite es la renovación menos el preaviso; sin renovación no hay", () => {
    expect(cancelByDate({ renewalDate: "2027-03-14", noticeDays: 30 })).toBe("2027-02-12");
    expect(cancelByDate({ renewalDate: "2027-03-14", noticeDays: 0 })).toBe("2027-03-14");
    expect(cancelByDate({ renewalDate: null, noticeDays: 30 })).toBeNull();
  });

  it("RF-MAN-46 (c): renovar suma un periodo y un día 31 no se sale del mes", () => {
    expect(nextRenewalDate("2027-03-14", 12)).toBe("2028-03-14");
    expect(nextRenewalDate("2027-08-31", 6)).toBe("2028-02-29");
  });

  it("RF-MAN-46 (e): vence pronto a 60 días o si ya pasó, y nunca uno de baja", () => {
    const today = "2026-12-21";
    expect(contractExpiresSoon({ status: "ACTIVE", renewalDate: "2027-02-19" }, today)).toBe(true);
    expect(contractExpiresSoon({ status: "ACTIVE", renewalDate: "2027-02-20" }, today)).toBe(false);
    expect(contractExpiresSoon({ status: "ACTIVE", renewalDate: "2026-01-01" }, today)).toBe(true);
    expect(contractExpiresSoon({ status: "ENDED", renewalDate: "2026-12-22" }, today)).toBe(false);
    expect(contractExpiresSoon({ status: "ACTIVE", renewalDate: null }, today)).toBe(false);
  });

  it("RF-MAN-45 (c): cada tipo tiene sus campos y todos los validan los datos del contrato", () => {
    expect(contractDetailFields("ELECTRICITY")).toContain("cups");
    expect(contractDetailFields("HOME_INSURANCE")).toEqual(["insuredBuildingCents", "insuredContentsCents", "assistancePhone"]);
    expect(contractDetailFields("UN_TIPO_FUTURO")).toEqual([]);
    for (const kind of MAINTENANCE_CONTRACT_KINDS) for (const field of contractDetailFields(kind)) expect(contractDetailsSchema.shape).toHaveProperty(field);
    expect(contractDetailsSchema.parse({ cups: "es0021000000000001aa" }).cups).toBe("ES0021000000000001AA");
    expect(contractDetailsSchema.parse({ cups: "ES0021000000000001AA0F" }).cups).toBe("ES0021000000000001AA0F");
    expect(contractDetailsSchema.safeParse({ cups: "ES123" }).success).toBe(false);
  });
});

describe("incidencias", () => {
  it("RF-MAN-34 (a y c): las transiciones son las de la tabla; cerrada, solo se reabre", () => {
    const table = Object.fromEntries(MAINTENANCE_ISSUE_STATUSES.map((from) => [from, nextIssueStatuses(from)]));
    expect(table["RESOLVED"]).toEqual(["OPEN"]);
    expect(table["DISCARDED"]).toEqual(["OPEN"]);
    for (const from of ["OPEN", "IN_PROGRESS", "WAITING"] as const) {
      expect(isUnresolvedIssue(from)).toBe(true);
      expect([...nextIssueStatuses(from), from].sort()).toEqual([...MAINTENANCE_ISSUE_STATUSES].sort());
    }
    expect(canTransitionIssue("RESOLVED", "DISCARDED")).toBe(false);
    expect(isUnresolvedIssue("RESOLVED")).toBe(false);
  });
});
