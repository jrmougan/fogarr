import { describe, expect, it } from "vitest";
import { chargesOfSplits, guardianshipForDraft } from "./guardian-draft";
import { accountlessHint } from "./split-draft";

const MEMBERS = [
  { id: "a", hasAccount: true, active: true },
  { id: "b", hasAccount: true, active: true },
  { id: "k", hasAccount: false, active: true },
  { id: "old", hasAccount: true, active: false },
];
const PROFILES = [{ memberId: "a" }, { memberId: "b", guardianMemberIds: [] }, { memberId: "k", guardianMemberIds: ["b"] }];

describe("tutores en el formulario", () => {
  it("RF-GAS-19 CA1: en un alta valen los tutores actuales", () => {
    expect([...guardianshipForDraft(MEMBERS, PROFILES)]).toEqual([["k", ["b"]]]);
  });

  it("RF-GAS-19 CA3: al editar, quien ya participaba conserva los tutores de entonces, o ninguno", () => {
    const charged = [{ memberId: "k", chargedTo: [{ memberId: "old", amountCents: 0 }, { memberId: "a", amountCents: 1 }] }];
    expect([...guardianshipForDraft(MEMBERS, PROFILES, charged)]).toEqual([["k", ["a", "old"]]]);
    expect([...guardianshipForDraft(MEMBERS, PROFILES, [{ memberId: "k" }])]).toEqual([]);
    expect([...guardianshipForDraft(MEMBERS, PROFILES, [{ memberId: "a" }])]).toEqual([["k", ["b"]]]);
    expect(chargesOfSplits(charged)).toEqual([
      { dependentMemberId: "k", guardianMemberId: "old", amountCents: 0 },
      { dependentMemberId: "k", guardianMemberId: "a", amountCents: 1 },
    ]);
  });

  it("RF-GAS-18 CA4: quien tiene tutores no avisa ni cuenta como adulto; quien no los tiene sigue avisando", () => {
    const members = [{ id: "a", hasAccount: true }, { id: "k", hasAccount: false, hasGuardians: true }, { id: "n", hasAccount: false }];
    expect(accountlessHint(["a", "k"], members, null)).toBeNull();
    expect(accountlessHint(["a", "k", "n"], members, null)).toEqual({ accountless: ["n"], adults: ["a"], canExclude: true });
  });
});
