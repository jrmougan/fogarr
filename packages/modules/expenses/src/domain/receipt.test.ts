import { describe, expect, it } from "vitest";
import vectors from "./__vectors__/itemized.json";
import {
  assertAssigneesParticipate,
  computeExpenseSplit,
  computeItemizedSplit,
  formatQuantity,
  groupLinesByAssignees,
  itemizedBreakdown,
  lineTotalCents,
  MAX_RECEIPT_LINES,
  parseQuantity,
  recalculateExpenseSplit,
  validateReceiptLines,
  type ItemizedLine,
} from "./receipt";
import { computeSplit, MAX_AMOUNT_CENTS, SplitError } from "./splits";

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const members = (count: number) => Array.from({ length: count }, (_, index) => `m${String(index + 1).padStart(2, "0")}`);
const lineOf = ([totalCents, assignees]: [number, string[]]): ItemizedLine => ({ totalCents, assigneeMemberIds: assignees });

/** Generador determinista (LCG): las pruebas de propiedades dan siempre los mismos casos. */
function generator(seed: number) {
  let state = seed >>> 0;
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % max;
  };
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof SplitError) return error.code;
    throw error;
  }
  return "(sin error)";
}

describe("vectores de referencia del reparto por líneas", () => {
  for (const vector of vectors.itemized) {
    it(`${vector.rf}: ${vector.name}`, () => {
      const lines = (vector.lines as Array<[number, string[]]>).map(lineOf);
      const participants = vector.participants.map((memberId) => ({ memberId }));
      if ("error" in vector) {
        expect(codeOf(() => computeItemizedSplit(vector.amountCents, lines, participants, vector.order))).toBe(vector.error);
        return;
      }
      const parts = computeItemizedSplit(vector.amountCents, lines, participants, vector.order);
      expect(parts.map((part) => part.amountCents)).toEqual(vector.expected);
      expect(sum(parts.map((part) => part.amountCents))).toBe(vector.amountCents);
      // El orden de llegada de los participantes y de los asignados no cambia el resultado.
      const shuffled = computeItemizedSplit(vector.amountCents, lines.map((line) => ({ ...line, assigneeMemberIds: [...(line.assigneeMemberIds ?? [])].reverse() })), [...participants].reverse(), vector.order);
      expect(shuffled).toEqual(parts);
    });
  }

  for (const vector of vectors.lineTotals) {
    it(`${vector.rf}: ${vector.quantity} × ${vector.unitPriceCents} céntimos = ${vector.expected}`, () => {
      expect(lineTotalCents(vector.quantity, vector.unitPriceCents)).toBe(vector.expected);
    });
  }
});

/**
 * Reparto por líneas de killbill (`calculateSplitAmountsFromLines`,
 * docs/killbill/02-reparto-saldos-liquidaciones.md §4.2 y docs/killbill/03-tickets-ocr.md
 * RN-49 a RN-52), transcrito SOLO como oráculo documental: común a partes iguales entre todos
 * con el resto a los primeros, lo exclusivo a su dueño y la diferencia con el importe ENTERA al
 * primero (puede dejarlo negativo). Una línea de killbill tiene como mucho un asignado. fogarr
 * NO lo usa (anexo A.3: grupos de asignados y prorrateo de la diferencia).
 */
function killbillItemized(amountCents: number, lines: ReadonlyArray<[number, string[]]>, members: readonly string[]): number[] {
  const equal = (total: number) => {
    const base = Math.floor(total / members.length);
    const rest = total - base * members.length;
    return members.map((_, index) => base + (index < rest ? 1 : 0));
  };
  if (!lines.some(([, assignees]) => assignees.length > 0) || members.length < 2) return equal(amountCents);
  const common = sum(lines.filter(([, assignees]) => assignees.length === 0).map(([total]) => total));
  const parts = equal(common).map(
    (part, index) => part + sum(lines.filter(([, assignees]) => assignees[0] === members[index]).map(([total]) => total)),
  );
  parts[0] = (parts[0] ?? 0) + amountCents - sum(parts);
  return parts;
}

describe("RF-GAS-26, RF-GAS-27: correspondencia del reparto por líneas con killbill (CE-06)", () => {
  for (const vector of vectors.itemized) {
    if (!("killbill" in vector) || !vector.expected) continue;
    const expected = vector.expected;
    it(`${vector.rf}: ${vector.name}: killbill daba ${JSON.stringify(vector.killbill)}; fogarr da ${JSON.stringify(expected)}`, () => {
      const lines = vector.lines as Array<[number, string[]]>;
      expect(lines.every(([, assignees]) => assignees.length <= 1)).toBe(true);
      const ordered = vector.order.filter((memberId) => vector.participants.includes(memberId));
      expect(killbillItemized(vector.amountCents, lines, ordered)).toEqual(vector.killbill);
      expect(sum(expected)).toBe(vector.amountCents);
      expect(expected.every((part) => part >= 0)).toBe(true);
    });
  }
});

describe("RF-GAS-26: reparto por líneas para N miembros", () => {
  it("una línea asignada a quien no participa es un error, no una carga silenciosa a otro (CA4)", () => {
    expect(codeOf(() => computeItemizedSplit(1000, [{ totalCents: 1000, assigneeMemberIds: ["m3"] }], [{ memberId: "m1" }, { memberId: "m2" }], ["m1", "m2", "m3"]))).toBe("RECEIPT_ASSIGNEE_INVALID");
  });

  it("RF-GAS-26 CA4: con cualquier estrategia, una línea asignada a quien no participa es RECEIPT_ASSIGNEE_INVALID (CA4)", () => {
    const lines = [{ totalCents: 700 }, { totalCents: 300, assigneeMemberIds: ["m2"] }];
    const both = [{ memberId: "m1" }, { memberId: "m2" }];
    // EXCLUSIVE de m1 con una línea de m2: el servidor la rechazaría.
    expect(codeOf(() => computeExpenseSplit(1000, { strategy: "EXCLUSIVE", participants: [{ memberId: "m1" }] }, ["m1", "m2"], lines))).toBe("RECEIPT_ASSIGNEE_INVALID");
    expect(codeOf(() => computeExpenseSplit(1000, { strategy: "EQUAL", participants: [{ memberId: "m1" }] }, ["m1", "m2"], lines))).toBe("RECEIPT_ASSIGNEE_INVALID");
    expect(computeExpenseSplit(1000, { strategy: "EXCLUSIVE", participants: [{ memberId: "m2" }] }, ["m1", "m2"], lines).map((part) => part.amountCents)).toEqual([1000]);
    expect(computeExpenseSplit(1000, { strategy: "SHARES", participants: both.map((participant) => ({ ...participant, value: 1 })) }, ["m1", "m2"], lines)).toHaveLength(2);
    expect(() => assertAssigneesParticipate(lines, ["m2"])).not.toThrow();
    try {
      assertAssigneesParticipate(lines, ["m1"]);
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ code: "RECEIPT_ASSIGNEE_INVALID", data: { line: 1 } });
    }
  });

  it("asignados o participantes repetidos no se aceptan", () => {
    expect(codeOf(() => computeItemizedSplit(1000, [{ totalCents: 1000, assigneeMemberIds: ["m1", "m1"] }], [{ memberId: "m1" }], ["m1"]))).toBe("RECEIPT_LINES_INVALID");
    expect(codeOf(() => computeItemizedSplit(1000, [{ totalCents: 1000 }], [{ memberId: "m1" }, { memberId: "m1" }], ["m1"]))).toBe("SPLIT_INVALID");
  });

  it("es la estrategia ITEMIZED de `computeExpenseSplit`; las demás no miran el desglose", () => {
    const lines = [{ totalCents: 700 }, { totalCents: 300, assigneeMemberIds: ["m2"] }];
    const participants = [{ memberId: "m1" }, { memberId: "m2" }];
    expect(computeExpenseSplit(1000, { strategy: "ITEMIZED", participants }, ["m1", "m2"], lines).map((part) => part.amountCents)).toEqual([350, 650]);
    expect(computeExpenseSplit(1000, { strategy: "EQUAL", participants }, ["m1", "m2"], lines).map((part) => part.amountCents)).toEqual([500, 500]);
    expect(codeOf(() => computeExpenseSplit(1000, { strategy: "ITEMIZED", participants }, ["m1", "m2"]))).toBe("SPLIT_INVALID");
  });

  it("propiedad: Σ partes = importe y ninguna parte negativa, de 1 a 8 participantes con líneas y asignaciones al azar", () => {
    const next = generator(20261210);
    for (let size = 1; size <= 8; size += 1) {
      const order = members(size);
      for (let round = 0; round < 120; round += 1) {
        const lines: ItemizedLine[] = Array.from({ length: 1 + next(12) }, () => {
          const count = next(size + 1);
          const assignees = order.filter(() => next(2) === 0).slice(0, count);
          return { totalCents: 1 + next(5000), assigneeMemberIds: assignees };
        });
        const linesTotal = sum(lines.map((line) => line.totalCents));
        // Importe con una diferencia al azar respecto a la suma de líneas (propina, descuento global).
        const amountCents = Math.max(1, linesTotal + next(2001) - 1000);
        const participants = order.map((memberId) => ({ memberId }));
        const parts = computeItemizedSplit(amountCents, lines, participants, order);
        expect(sum(parts.map((part) => part.amountCents)), `${amountCents} entre ${size}`).toBe(amountCents);
        expect(parts.every((part) => Number.isSafeInteger(part.amountCents) && part.amountCents >= 0)).toBe(true);
        expect(parts.map((part) => part.memberId)).toEqual(order);
        expect(computeItemizedSplit(amountCents, [...lines], [...participants].reverse(), order)).toEqual(parts);
      }
    }
  });

  it("RF-GAS-26 CA6: propiedad: líneas sin asignar ⇒ mismo resultado que EQUAL, con o sin diferencia y con descuentos", () => {
    const next = generator(3);
    for (let round = 0; round < 600; round += 1) {
      const order = members(1 + next(8));
      // Participantes: un subconjunto no vacío del hogar.
      const chosen = order.filter(() => next(3) !== 0);
      const participants = (chosen.length > 0 ? chosen : [order[0] as string]).map((memberId) => ({ memberId }));
      const lines: ItemizedLine[] = Array.from({ length: 1 + next(30) }, () => ({ totalCents: next(4000) - (next(5) === 0 ? 2500 : 0), assigneeMemberIds: next(2) === 0 ? [] : undefined }));
      const amountCents = 1 + next(20000);
      const itemized = computeItemizedSplit(amountCents, lines, participants, order);
      expect(itemized, `${amountCents} entre ${participants.length}`).toEqual(computeSplit(amountCents, { strategy: "EQUAL", participants }, order));
    }
  });

  it("RF-GAS-17: propiedad: recalcular con el mismo importe y las mismas líneas es la identidad", () => {
    const next = generator(91);
    for (let round = 0; round < 600; round += 1) {
      const order = members(1 + next(6));
      const lines: ItemizedLine[] = Array.from({ length: 1 + next(15) }, () => ({ totalCents: 1 + next(3000), assigneeMemberIds: order.filter(() => next(3) === 0) }));
      const linesTotal = sum(lines.map((line) => line.totalCents));
      const amountCents = Math.max(1, linesTotal + next(1001) - 500);
      const parts = computeItemizedSplit(amountCents, lines, order.map((memberId) => ({ memberId })), order);
      const stored = parts.map((part) => ({ ...part, active: next(4) !== 0 }));
      expect(recalculateExpenseSplit(amountCents, "ITEMIZED", stored, lines)).toEqual(parts);
    }
  });

  it("propiedad: con descuentos (líneas negativas) las partes suman el importe o el error es SPLIT_NEGATIVE, nunca otra cosa", () => {
    const next = generator(77);
    let negatives = 0;
    for (let round = 0; round < 400; round += 1) {
      const order = members(2 + next(4));
      const lines: ItemizedLine[] = Array.from({ length: 1 + next(8) }, () => ({ totalCents: next(3000) - 800, assigneeMemberIds: next(3) === 0 ? [] : [order[next(order.length)] as string] }));
      const amountCents = 1 + next(6000);
      try {
        const parts = computeItemizedSplit(amountCents, lines, order.map((memberId) => ({ memberId })), order);
        expect(sum(parts.map((part) => part.amountCents))).toBe(amountCents);
        expect(parts.every((part) => part.amountCents >= 0)).toBe(true);
      } catch (error) {
        expect(error).toBeInstanceOf(SplitError);
        expect((error as SplitError).code).toBe("SPLIT_NEGATIVE");
        negatives += 1;
      }
    }
    expect(negatives).toBeGreaterThan(0);
  });
});

describe("RF-GAS-27: diferencia entre líneas e importe", () => {
  it("el desglose informa suma de líneas, diferencia y cómo se reparte (CA1)", () => {
    const participants = [{ memberId: "m1" }, { memberId: "m2" }];
    const proportional = itemizedBreakdown(2420, [{ totalCents: 1540, assigneeMemberIds: ["m1"] }, { totalCents: 1000, assigneeMemberIds: ["m2"] }], participants, ["m1", "m2"]);
    expect(proportional).toMatchObject({ linesTotalCents: 2540, differenceCents: -120, proration: "proportional", subtotals: [1540, 1000] });
    expect(sum(proportional.amounts)).toBe(2420);
    expect(proportional.amounts).toEqual([1467, 953]);
    expect(itemizedBreakdown(1000, [{ totalCents: 1000 }], participants, ["m1", "m2"])).toMatchObject({ differenceCents: 0, proration: "none", amounts: [500, 500] });
    expect(itemizedBreakdown(500, [{ totalCents: 100, assigneeMemberIds: ["m1"] }, { totalCents: -100, assigneeMemberIds: ["m2"] }], participants, ["m1", "m2"])).toMatchObject({ proration: "equal", amounts: [350, 150] });
  });

  it("la vista previa no lanza por una parte negativa: la enseña; guardar sí lo rechaza (CA3)", () => {
    const participants = [{ memberId: "m1" }, { memberId: "m2" }];
    const lines = [{ totalCents: 900, assigneeMemberIds: ["m1"] }, { totalCents: -800, assigneeMemberIds: ["m2"] }];
    expect(itemizedBreakdown(100, lines, participants, ["m1", "m2"]).amounts).toEqual([900, -800]);
    expect(codeOf(() => computeItemizedSplit(100, lines, participants, ["m1", "m2"]))).toBe("SPLIT_NEGATIVE");
  });
});

describe("RF-GAS-17: ITEMIZED se recalcula desde las líneas guardadas", () => {
  const stored = [
    { memberId: "m1", amountCents: 350, inputValue: null, active: true },
    { memberId: "m2", amountCents: 650, inputValue: null, active: false },
  ];
  const lines = [{ totalCents: 700 }, { totalCents: 300, assigneeMemberIds: ["m2"] }];

  it("con los mismos participantes, sigan o no en el hogar, y el importe nuevo", () => {
    expect(recalculateExpenseSplit(2000, "ITEMIZED", stored, lines).map((part) => [part.memberId, part.amountCents])).toEqual([["m1", 700], ["m2", 1300]]);
  });

  it("sin líneas no hay de dónde recalcular: SPLIT_REQUIRED; el resto de estrategias sigue igual", () => {
    expect(codeOf(() => recalculateExpenseSplit(2000, "ITEMIZED", stored, []))).toBe("SPLIT_REQUIRED");
    expect(recalculateExpenseSplit(2001, "EQUAL", stored, lines).map((part) => part.amountCents)).toEqual([1001, 1000]);
  });
});

describe("RF-GAS-25: desglose editable", () => {
  it("normaliza una línea válida: descripción recortada, cantidad canónica y asignados", () => {
    expect(validateReceiptLines([{ description: "  LECHE  ", quantity: "1.500", unitPriceCents: 120, totalCents: 180, assigneeMemberIds: ["m1"] }, { description: "", unitPriceCents: -50, totalCents: -50 }])).toEqual([
      { description: "LECHE", quantity: "1.5", unitPriceCents: 120, totalCents: 180, assigneeMemberIds: ["m1"] },
      { description: "", quantity: "1", unitPriceCents: -50, totalCents: -50, assigneeMemberIds: [] },
    ]);
  });

  it("rechaza lo que no cabe: más de 300 líneas, importes no enteros o enormes, cantidades imposibles, descripciones gigantes", () => {
    const line = { description: "A", unitPriceCents: 100, totalCents: 100 };
    expect(validateReceiptLines(Array.from({ length: MAX_RECEIPT_LINES }, () => line))).toHaveLength(MAX_RECEIPT_LINES);
    expect(codeOf(() => validateReceiptLines(Array.from({ length: MAX_RECEIPT_LINES + 1 }, () => line)))).toBe("RECEIPT_LINES_INVALID");
    for (const bad of [
      { ...line, totalCents: 1.5 },
      { ...line, totalCents: Number.NaN },
      { ...line, totalCents: MAX_AMOUNT_CENTS + 1 },
      { ...line, unitPriceCents: -MAX_AMOUNT_CENTS - 1 },
      { ...line, quantity: "0" },
      { ...line, quantity: "-1" },
      { ...line, quantity: "1,5" },
      { ...line, quantity: "1.2345" },
      { ...line, quantity: "1e3" },
      { ...line, description: "x".repeat(201) },
      { ...line, assigneeMemberIds: ["m1", "m1"] },
    ]) {
      expect(codeOf(() => validateReceiptLines([bad])), JSON.stringify(bad).slice(0, 60)).toBe("RECEIPT_LINES_INVALID");
    }
  });

  it("la cantidad admite fracciones de hasta tres decimales (productos al peso)", () => {
    expect(parseQuantity("0.345")).toBe(345);
    expect(parseQuantity("6")).toBe(6000);
    expect(parseQuantity("")).toBeNull();
    expect(formatQuantity(1000)).toBe("1");
    expect(formatQuantity(345)).toBe("0.345");
    expect(formatQuantity(12_050)).toBe("12.05");
  });
});

describe("RF-GAS-06: resumen «Común / Solo X» del desglose", () => {
  it("agrupa las líneas por a quién están asignadas, con el grupo común primero", () => {
    const groups = groupLinesByAssignees(
      [
        { totalCents: 500, assigneeMemberIds: ["m2"] },
        { totalCents: 1000 },
        { totalCents: 300, assigneeMemberIds: ["m2", "m1"] },
        { totalCents: 200, assigneeMemberIds: [] },
        { totalCents: 100, assigneeMemberIds: ["m1", "m2"] },
        { totalCents: 50, assigneeMemberIds: ["m1"] },
      ],
      ["m1", "m2"],
    );
    expect(groups).toEqual([
      { memberIds: [], totalCents: 1200, lines: 2 },
      { memberIds: ["m1"], totalCents: 50, lines: 1 },
      { memberIds: ["m2"], totalCents: 500, lines: 1 },
      { memberIds: ["m1", "m2"], totalCents: 400, lines: 2 },
    ]);
  });
});
