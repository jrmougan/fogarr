import { describe, expect, it } from "vitest";
import { accountlessHint, previewSplit, sharesAmong, withoutParticipants, type SplitDraft, type SplitMemberInfo } from "./split-draft";

// Aviso del editor de reparto cuando participa un miembro sin cuenta (RF-GAS-18 CA4, decisión
// D8). Hogar de dos adultos (a, b) y un niño sin cuenta (k), en orden canónico.

const MEMBERS: SplitMemberInfo[] = [
  { id: "a", hasAccount: true },
  { id: "b", hasAccount: true },
  { id: "k", hasAccount: false },
];
const ORDER = MEMBERS.map((member) => member.id);
const profiles = [
  { memberId: "a", includeInDefaultSplit: true, defaultShares: 2 },
  { memberId: "b", includeInDefaultSplit: true, defaultShares: 1 },
  { memberId: "k", includeInDefaultSplit: false, defaultShares: 1 },
];

describe("aviso de miembros sin cuenta en el reparto", () => {
  it("RF-GAS-18 CA4: sin el niño no hay aviso", () => {
    expect(accountlessHint(["a", "b"], MEMBERS, null)).toBeNull();
  });

  it("RF-GAS-18 CA4: el niño con parte avisa y propone pesos entre los adultos que participan o quitarlo", () => {
    const draft: SplitDraft = { strategy: "EQUAL", participants: ["a", "b", "k"], values: {} };
    const preview = previewSplit(900, draft, ORDER);
    expect(accountlessHint(draft.participants, MEMBERS, preview.parts)).toEqual({ accountless: ["k"], adults: ["a", "b"], canExclude: true });
    // Sin partes calculadas (importe aún no válido) basta con estar marcado.
    expect(accountlessHint(draft.participants, MEMBERS, null)).toEqual({ accountless: ["k"], adults: ["a", "b"], canExclude: true });
  });

  it("RF-GAS-18 CA4: un niño con parte 0 no genera deuda y no avisa", () => {
    const draft: SplitDraft = { strategy: "CUSTOM", participants: ["a", "b", "k"], values: { a: "5", b: "4", k: "0" } };
    const preview = previewSplit(900, draft, ORDER);
    expect(preview.error).toBeNull();
    expect(accountlessHint(draft.participants, MEMBERS, preview.parts)).toBeNull();
  });

  it("RF-GAS-18 CA4: favor solo para el niño: propone pesos entre todos los adultos activos y no ofrece quitarlo", () => {
    const members = [...MEMBERS, { id: "x", hasAccount: true, active: false }];
    expect(accountlessHint(["k"], members, [{ memberId: "k", amountCents: 900, inputValue: null }])).toEqual({ accountless: ["k"], adults: ["a", "b"], canExclude: false });
  });

  it("RF-GAS-18 CA4: sin ningún adulto entre quien repartir no hay nada que proponer", () => {
    expect(accountlessHint(["k"], [{ id: "k", hasAccount: false }], null)).toBeNull();
  });

  it("RF-GAS-18 CA4: «por pesos entre los adultos» deja al niño fuera con el peso de cada perfil y cuadra", () => {
    const draft: SplitDraft = { strategy: "EQUAL", participants: ["a", "b", "k"], values: {} };
    const next = sharesAmong(draft, ["a", "b"], profiles);
    expect(next).toEqual({ strategy: "SHARES", participants: ["a", "b"], values: { a: "2", b: "1" } });
    const preview = previewSplit(900, next, ORDER);
    expect(preview.parts?.map((part) => [part.memberId, part.amountCents])).toEqual([
      ["a", 600],
      ["b", 300],
    ]);
    expect(accountlessHint(next.participants, MEMBERS, preview.parts)).toBeNull();
  });

  it("RF-GAS-18 CA4: en «Pesos» conserva lo tecleado de cada adulto; sin perfil, peso 1", () => {
    const draft: SplitDraft = { strategy: "SHARES", participants: ["a", "b", "k"], values: { a: "3", b: "x", k: "1" } };
    expect(sharesAmong(draft, ["a", "b"])).toEqual({ strategy: "SHARES", participants: ["a", "b"], values: { a: "3", b: "1" } });
  });

  it("RF-GAS-18 CA4: quitar al niño conserva la estrategia y los valores", () => {
    const draft: SplitDraft = { strategy: "PERCENT", participants: ["a", "k", "b"], values: { a: "50", b: "50", k: "0" } };
    expect(withoutParticipants(draft, ["k"])).toEqual({ strategy: "PERCENT", participants: ["a", "b"], values: { a: "50", b: "50", k: "0" } });
    expect(withoutParticipants(draft, ["z"])).toBe(draft);
  });
});
