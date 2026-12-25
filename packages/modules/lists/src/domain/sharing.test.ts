import { describe, expect, it } from "vitest";
import { sharedWithOthers, visibilityLoss, visibilityOptions } from "./sharing";

const list = (visibility: string, values: object = {}) => ({ visibility, ownerMemberId: null, createdByMemberId: "ana", sharedWithMemberIds: [] as string[], ...values });

describe("RF-LIS-26 (vista): quién ve una lista", () => {
  it("RF-LIS-02 CA2, RF-LIS-26: cada persona solo puede elegir lo que el servidor le aceptaría, además de lo que ya hay", () => {
    expect(visibilityOptions({ memberId: "ana", role: "MEMBER" }, list("HOUSEHOLD"), true)).toEqual(["HOUSEHOLD", "RESTRICTED", "PRIVATE"]);
    expect(visibilityOptions({ memberId: "luis", role: "ADMIN" }, list("HOUSEHOLD"), true)).toEqual(["HOUSEHOLD", "PRIVATE"]);
    expect(visibilityOptions({ memberId: "luis", role: "MEMBER" }, list("HOUSEHOLD"), true)).toEqual(["HOUSEHOLD"]);
    expect(visibilityOptions({ memberId: "luis", role: "OWNER" }, list("RESTRICTED", { sharedWithMemberIds: ["luis"] }), true)).toEqual(["RESTRICTED"]);
    // Quien la creó ya no está: quien la ve puede abrirla, no quedársela.
    expect(visibilityOptions({ memberId: "luis", role: "OWNER" }, list("RESTRICTED", { sharedWithMemberIds: ["luis"] }), false)).toEqual(["HOUSEHOLD", "RESTRICTED"]);
  });

  it("RF-LIS-26: las demás personas que la ven, contando a quien la creó y sin contar a quien mira", () => {
    const shared = list("RESTRICTED", { sharedWithMemberIds: ["bea", "luis"] });
    expect(sharedWithOthers(shared, "ana")).toEqual(["bea", "luis"]);
    expect(sharedWithOthers(shared, "luis")).toEqual(["ana", "bea"]);
    expect(sharedWithOthers(list("RESTRICTED"), "ana")).toEqual([]);
    expect(sharedWithOthers(list("RESTRICTED", { createdByMemberId: null }), "bea")).toEqual([]);
    expect(sharedWithOthers(list("HOUSEHOLD"), "ana")).toBeNull();
  });

  it("RF-LIS-20 CA4: solo dejar de enseñarla a todo el hogar olvida sugerencias; enseñarla a más gente no quita nada", () => {
    expect(visibilityLoss("HOUSEHOLD", "RESTRICTED")).toBe("history");
    expect(visibilityLoss("HOUSEHOLD", "PRIVATE")).toBe("history");
    expect(visibilityLoss("RESTRICTED", "PRIVATE")).toBe("assignees");
    for (const [from, to] of [["PRIVATE", "RESTRICTED"], ["PRIVATE", "HOUSEHOLD"], ["RESTRICTED", "HOUSEHOLD"], ["PRIVATE", "PRIVATE"]] as const) expect(visibilityLoss(from, to)).toBeNull();
  });
});
