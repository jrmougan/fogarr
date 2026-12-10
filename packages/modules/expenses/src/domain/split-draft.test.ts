import { describe, expect, it } from "vitest";
import { computeExpenseSplit } from "./receipt";
import {
  defaultDraft,
  draftFromSplits,
  draftToInput,
  formatAmountInput,
  formatPercent,
  parseAmount,
  parsePercent,
  previewSplit,
  toggleParticipant,
  withStrategy,
  withValue,
  type SplitDraft,
} from "./split-draft";
import { computeSplit } from "./splits";

const ORDER = ["a", "b", "c"];
const profiles = [
  { memberId: "a", includeInDefaultSplit: true, defaultShares: 2 },
  { memberId: "b", includeInDefaultSplit: true, defaultShares: 1 },
  { memberId: "c", includeInDefaultSplit: false, defaultShares: 1 },
];

describe("borrador del reparto", () => {
  it("lee y escribe porcentajes e importes de formulario sin coma flotante", () => {
    expect(parsePercent("33,33")).toBe(3333);
    expect(parsePercent("33.3")).toBe(3330);
    expect(parsePercent("100")).toBe(10000);
    expect(parsePercent("")).toBeNull();
    expect(parsePercent("12,345")).toBeNull();
    expect(parsePercent("-5")).toBeNull();
    expect(formatPercent(3333)).toBe("33,33");
    expect(formatPercent(3330)).toBe("33,3");
    expect(formatPercent(5000)).toBe("50");
    expect(formatPercent(5, ".")).toBe("0.05");
    expect(formatAmountInput(1250)).toBe("12,50");
    expect(formatAmountInput(5, ".")).toBe("0.05");
    expect(parseAmount("12,5")).toBe(1250);
    expect(parseAmount("-1")).toBeNull();
    expect(parseAmount("doce")).toBeNull();
  });

  it("RF-GAS-18 CA1, RF-GAS-20: el borrador de un gasto nuevo sale del reparto predeterminado y de los perfiles", () => {
    expect(defaultDraft("EQUAL", profiles)).toEqual({ strategy: "EQUAL", participants: ["a", "b"], values: {} });
    const shares = defaultDraft("SHARES", profiles);
    expect(shares.participants).toEqual(["a", "b"]);
    expect(previewSplit(900, shares, ORDER).parts?.map((part) => part.amountCents)).toEqual([600, 300]);
  });

  it("RF-GAS-12 CA1: en importes exactos dice cuánto falta o cuánto sobra", () => {
    const draft: SplitDraft = { strategy: "CUSTOM", participants: ["a", "b"], values: { a: "4", b: "5,00" } };
    expect(previewSplit(1000, draft, ORDER)).toMatchObject({ error: "SPLIT_SUM_MISMATCH", remaining: 100, parts: null });
    expect(previewSplit(800, draft, ORDER)).toMatchObject({ error: "SPLIT_SUM_MISMATCH", remaining: -100 });
    const exact = previewSplit(900, draft, ORDER);
    expect(exact).toMatchObject({ error: null, remaining: 0 });
    expect(exact.parts?.map((part) => part.amountCents)).toEqual([400, 500]);
    // Un campo vacío cuenta como cero; uno que no es un importe invalida el borrador.
    expect(previewSplit(400, withValue(draft, "b", ""), ORDER)).toMatchObject({ error: null, remaining: 0 });
    expect(previewSplit(400, withValue(draft, "b", "x"), ORDER)).toMatchObject({ input: null, error: "SPLIT_INVALID", remaining: null });
  });

  it("RF-GAS-13: en porcentajes dice los puntos que faltan y calcula como el servidor", () => {
    const draft: SplitDraft = { strategy: "PERCENT", participants: ["a", "b", "c"], values: { a: "33,33", b: "33,33", c: "33,33" } };
    expect(previewSplit(1000, draft, ORDER)).toMatchObject({ error: "SPLIT_PERCENT_MISMATCH", remaining: 1 });
    const ok = previewSplit(1000, withValue(draft, "c", "33,34"), ORDER);
    expect(ok.error).toBeNull();
    expect(ok.parts?.map((part) => part.amountCents)).toEqual([333, 333, 334]);
    expect(ok.parts).toEqual(computeExpenseSplit(1000, ok.input ?? { strategy: "EQUAL", participants: [] }, ORDER));
  });

  it("sin importe válido todavía no hay partes ni error de reparto", () => {
    expect(previewSplit(null, { strategy: "EQUAL", participants: ["a"], values: {} }, ORDER)).toEqual({
      input: { strategy: "EQUAL", participants: [{ memberId: "a" }] },
      parts: null,
      error: null,
      remaining: null,
    });
  });

  it("RF-GAS-15: en un favor solo cabe un beneficiario; sin ninguno, el reparto no vale", () => {
    let draft = withStrategy({ strategy: "EQUAL", participants: ["a", "b"], values: {} }, "EXCLUSIVE");
    expect(draft.participants).toEqual(["a"]);
    draft = toggleParticipant(draft, "c", true);
    expect(draft.participants).toEqual(["c"]);
    expect(previewSplit(500, draft, ORDER).parts).toEqual([{ memberId: "c", amountCents: 500, inputValue: null }]);
    expect(previewSplit(500, toggleParticipant(draft, "c", false), ORDER).error).not.toBeNull();
  });

  it("cambiar de estrategia conserva a los participantes y no arrastra valores de otra", () => {
    const custom: SplitDraft = { strategy: "CUSTOM", participants: ["a", "c"], values: { a: "3", c: "7" } };
    const shares = withStrategy(custom, "SHARES", profiles);
    expect(shares).toEqual({ strategy: "SHARES", participants: ["a", "c"], values: { a: "2", b: "1", c: "1" } });
    expect(withStrategy(shares, "PERCENT").values).toEqual({});
    expect(withStrategy(shares, "SHARES")).toBe(shares);
    // Quien entra en un reparto por pesos sin peso tecleado recibe 1.
    expect(toggleParticipant({ strategy: "SHARES", participants: [], values: {} }, "b", true).values).toEqual({ b: "1" });
    expect(draftToInput({ strategy: "SHARES", participants: ["a"], values: { a: "0,5" } })).toBeNull();
  });

  it("RF-GAS-13, RF-GAS-14: un gasto guardado se reabre con su estrategia y sus valores, y vuelve a dar las mismas partes", () => {
    const cases: Array<[number, Parameters<typeof computeSplit>[1]]> = [
      [1000, { strategy: "PERCENT", participants: [{ memberId: "a", value: 3333 }, { memberId: "b", value: 3333 }, { memberId: "c", value: 3334 }] }],
      [1000, { strategy: "SHARES", participants: [{ memberId: "a", value: 2 }, { memberId: "c", value: 1 }] }],
      [1000, { strategy: "CUSTOM", participants: [{ memberId: "a", value: 995 }, { memberId: "b", value: 5 }] }],
      [101, { strategy: "EQUAL", participants: [{ memberId: "b" }, { memberId: "c" }] }],
      [700, { strategy: "EXCLUSIVE", participants: [{ memberId: "b" }] }],
    ];
    for (const [amount, input] of cases) {
      const parts = computeSplit(amount, input, ORDER);
      const draft = draftFromSplits(input.strategy, parts);
      expect(draft.strategy).toBe(input.strategy);
      expect(previewSplit(amount, draft, ORDER).parts, input.strategy).toEqual(parts);
    }
    // Por líneas de ticket (todavía sin editor): se abre como importes exactos.
    const itemized = draftFromSplits("ITEMIZED", [{ memberId: "a", amountCents: 120, inputValue: null }, { memberId: "b", amountCents: 5, inputValue: null }]);
    expect(itemized).toEqual({ strategy: "CUSTOM", participants: ["a", "b"], values: { a: "1,20", b: "0,05" } });
  });
});

describe("RF-GAS-26: «Por líneas» en el editor de reparto", () => {
  const lines = [{ totalCents: 1774 }, { totalCents: 718, assigneeMemberIds: ["b"] }];

  it("la vista previa usa la misma función que el servidor y no lleva valores por participante (CA1)", () => {
    const draft: SplitDraft = { strategy: "ITEMIZED", participants: ["b", "a"], values: {} };
    const preview = previewSplit(2492, draft, ORDER, lines);
    expect(preview.input).toEqual({ strategy: "ITEMIZED", participants: [{ memberId: "b" }, { memberId: "a" }] });
    expect(preview.parts?.map((part) => [part.memberId, part.amountCents])).toEqual([["a", 887], ["b", 1605]]);
    expect(preview.error).toBeNull();
  });

  it("sin desglose, o con una línea de quien no participa, la vista previa da el error del servidor (CA4)", () => {
    expect(previewSplit(1000, { strategy: "ITEMIZED", participants: ["a"], values: {} }, ORDER).error).toBe("SPLIT_INVALID");
    expect(previewSplit(2492, { strategy: "ITEMIZED", participants: ["a"], values: {} }, ORDER, lines).error).toBe("RECEIPT_ASSIGNEE_INVALID");
  });

  it("RF-GAS-26 CA4: con cualquier estrategia, una línea de quien no participa da RECEIPT_ASSIGNEE_INVALID en la vista previa (CA4)", () => {
    // Pasar a «Solo uno» con una línea de b y elegir a a: el servidor respondería 422.
    const exclusive = withStrategy({ strategy: "EQUAL", participants: ["a", "b"], values: {} }, "EXCLUSIVE");
    expect(exclusive.participants).toEqual(["a"]);
    expect(previewSplit(2492, exclusive, ORDER, lines)).toMatchObject({ parts: null, error: "RECEIPT_ASSIGNEE_INVALID" });
    const valuesOf = { EQUAL: {}, CUSTOM: { a: "24,92", c: "0" }, PERCENT: { a: "100", c: "0" }, SHARES: { a: "1", c: "1" } };
    for (const strategy of ["EQUAL", "CUSTOM", "PERCENT", "SHARES"] as const) {
      const draft: SplitDraft = { strategy, participants: ["a", "c"], values: valuesOf[strategy] };
      expect(previewSplit(2492, draft, ORDER, lines).error, strategy).toBe("RECEIPT_ASSIGNEE_INVALID");
    }
    expect(previewSplit(2492, { strategy: "EXCLUSIVE", participants: ["b"], values: {} }, ORDER, lines).error).toBeNull();
  });

  it("RF-GAS-04: un gasto por líneas se reabre «Por líneas» si conserva su desglose; si no, como importes", () => {
    const splits = [{ memberId: "a", amountCents: 887, inputValue: null }, { memberId: "b", amountCents: 1605, inputValue: null }];
    expect(draftFromSplits("ITEMIZED", splits, ",", true)).toEqual({ strategy: "ITEMIZED", participants: ["a", "b"], values: {} });
    expect(draftFromSplits("ITEMIZED", splits).strategy).toBe("CUSTOM");
    expect(withStrategy({ strategy: "EQUAL", participants: ["a", "b"], values: {} }, "ITEMIZED")).toEqual({ strategy: "ITEMIZED", participants: ["a", "b"], values: {} });
  });
});
