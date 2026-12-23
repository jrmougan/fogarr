import { describe, expect, it } from "vitest";
import vectors from "./__vectors__/splits.json";
import {
  canonicalMemberOrder,
  computeSplit,
  defaultSplit,
  MAX_AMOUNT_CENTS,
  recalculateSplit,
  SplitError,
  splitEqually,
  type SplitInput,
  type StoredSplitPart,
} from "./splits";
import { SUPPORTED_SPLIT_STRATEGIES } from "./types";

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const members = (count: number) => Array.from({ length: count }, (_, index) => `m${String(index + 1).padStart(2, "0")}`);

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

describe("vectores de referencia del reparto", () => {
  for (const vector of vectors.compute) {
    it(`${vector.rf}: ${vector.name}`, () => {
      const parts = computeSplit(vector.amountCents, vector.split as SplitInput, vector.order);
      expect(parts.map((part) => part.amountCents)).toEqual(vector.expected);
      if ("expectedMembers" in vector) expect(parts.map((part) => part.memberId)).toEqual(vector.expectedMembers);
      expect(sum(parts.map((part) => part.amountCents))).toBe(vector.amountCents);
    });
  }

  for (const vector of vectors.recalculate) {
    it(`${vector.rf}: al cambiar el importe, ${vector.name}`, () => {
      const stored: StoredSplitPart[] = vector.stored.map((amountCents, index) => ({
        memberId: `m${index + 1}`,
        amountCents,
        inputValue: vector.inputValues[index] ?? null,
        active: true,
      }));
      const parts = recalculateSplit(vector.amountCents, vector.strategy, stored);
      expect(parts.map((part) => part.amountCents)).toEqual(vector.expected);
      // Un CUSTOM guardado sin lo tecleado toma sus partes como tecleadas (RF-GAS-17).
      expect(parts.map((part) => part.inputValue)).toEqual("expectedInputValues" in vector ? vector.expectedInputValues : vector.inputValues);
    });
  }
});

/**
 * Reescalado de killbill (`rescaleSplits`, docs/killbill/02-reparto-saldos-liquidaciones.md
 * §4.3 y RN-19), transcrito del pseudocódigo SOLO como oráculo documental: suelo por persona y
 * la diferencia entera al primero; con total antiguo ≤ 0, a partes iguales con el resto a los
 * primeros. fogarr NO lo usa (anexo A.4: `allocate`, mayor resto).
 */
function killbillRescale(previous: readonly number[], newTotal: number): number[] {
  if (previous.length === 0) return [];
  const old = sum(previous);
  if (old <= 0) {
    const base = Math.floor(newTotal / previous.length);
    const rest = newTotal - base * previous.length;
    return previous.map((_, index) => base + (index < rest ? 1 : 0));
  }
  const parts = previous.map((part) => Math.floor((part * newTotal) / old));
  parts[0] = (parts[0] ?? 0) + newTotal - sum(parts);
  return parts;
}

describe("RF-GAS-17: correspondencia del reescalado CUSTOM con killbill (CE-06)", () => {
  for (const vector of vectors.recalculate) {
    if (!("killbill" in vector)) continue;
    it(`RF-GAS-17: ${vector.name}: killbill daba ${JSON.stringify(vector.killbill)}; fogarr da ${JSON.stringify(vector.expected)} y conserva la suma y a todos los participantes`, () => {
      expect(killbillRescale(vector.stored, vector.amountCents)).toEqual(vector.killbill);
      expect(sum(vector.expected)).toBe(vector.amountCents);
      expect(vector.expected).toHaveLength(vector.stored.length);
    });
  }

  it("RF-GAS-17 (propiedad): con 2 a 6 participantes, fogarr y killbill solo difieren en a quién van los céntimos del redondeo: ninguna parte se aleja más de N − 1 céntimos", () => {
    const next = generator(4242);
    for (let round = 0; round < 500; round += 1) {
      const count = 2 + next(5);
      const stored = Array.from({ length: count }, () => next(5000));
      if (sum(stored) === 0) stored[0] = 1;
      const amount = 1 + next(20000);
      const fogarr = recalculateSplit(
        amount,
        "CUSTOM",
        stored.map((amountCents, index) => ({ memberId: `m${index + 1}`, amountCents, inputValue: null, active: true })),
      ).map((part) => part.amountCents);
      const killbill = killbillRescale(stored, amount);
      expect(sum(fogarr)).toBe(amount);
      expect(sum(killbill)).toBe(amount);
      fogarr.forEach((part, index) => expect(Math.abs(part - (killbill[index] ?? 0))).toBeLessThanOrEqual(count - 1));
    }
  });
});

describe("RF-GAS-11: participantes y reparto a partes iguales", () => {
  it("solo los participantes tienen parte: en un hogar de 5 se reparte entre 3 y los otros 2 no aparecen", () => {
    const parts = computeSplit(900, { strategy: "EQUAL", participants: [{ memberId: "m02" }, { memberId: "m04" }, { memberId: "m05" }] }, members(5));
    expect(parts).toEqual([
      { memberId: "m02", amountCents: 300, inputValue: null },
      { memberId: "m04", amountCents: 300, inputValue: null },
      { memberId: "m05", amountCents: 300, inputValue: null },
    ]);
  });

  it("con menos céntimos que participantes, los últimos se quedan a cero pero conservan su fila", () => {
    expect(computeSplit(2, { strategy: "EQUAL", participants: members(4).map((memberId) => ({ memberId })) }, members(4)).map((part) => part.amountCents)).toEqual([1, 1, 0, 0]);
  });
});

describe("RF-GAS-12: importes exactos", () => {
  const order = members(3);
  const custom = (values: Array<[string, number | undefined]>): SplitInput => ({ strategy: "CUSTOM", participants: values.map(([memberId, value]) => ({ memberId, value })) });

  it("si la suma no es el total, SPLIT_SUM_MISMATCH con la diferencia: positiva si faltan y negativa si sobra", () => {
    try {
      computeSplit(1000, custom([["m01", 400], ["m02", 500]]), order);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(SplitError);
      expect((error as SplitError).code).toBe("SPLIT_SUM_MISMATCH");
      expect((error as SplitError).data).toEqual({ differenceCents: 100 });
    }
    try {
      computeSplit(1000, custom([["m01", 800], ["m02", 500]]), order);
      expect.unreachable();
    } catch (error) {
      expect((error as SplitError).data).toEqual({ differenceCents: -300 });
    }
  });

  it("rechaza importes negativos, no enteros, ausentes y miembros repetidos", () => {
    expect(codeOf(() => computeSplit(1000, custom([["m01", -100], ["m02", 1100]]), order))).toBe("SPLIT_INVALID");
    expect(codeOf(() => computeSplit(1000, custom([["m01", 500.5], ["m02", 499.5]]), order))).toBe("SPLIT_INVALID");
    expect(codeOf(() => computeSplit(1000, custom([["m01", undefined], ["m02", 1000]]), order))).toBe("SPLIT_INVALID");
    expect(codeOf(() => computeSplit(1000, custom([["m01", Number.NaN], ["m02", 1000]]), order))).toBe("SPLIT_INVALID");
    expect(codeOf(() => computeSplit(1000, custom([["m01", 500], ["m01", 500]]), order))).toBe("SPLIT_INVALID");
  });

  it("un participante que no es miembro activo es SPLIT_MEMBER_INVALID", () => {
    expect(codeOf(() => computeSplit(1000, custom([["m01", 500], ["ajeno", 500]]), order))).toBe("SPLIT_MEMBER_INVALID");
  });

  it("admite ceros y no obliga a incluir a todos", () => {
    expect(computeSplit(1000, custom([["m03", 0], ["m01", 1000]]), order)).toEqual([
      { memberId: "m01", amountCents: 1000, inputValue: 1000 },
      { memberId: "m03", amountCents: 0, inputValue: 0 },
    ]);
  });
});

describe("RF-GAS-13: porcentajes en puntos básicos", () => {
  const order = members(3);
  const percent = (...points: number[]): SplitInput => ({ strategy: "PERCENT", participants: points.map((value, index) => ({ memberId: order[index] as string, value })) });

  it("deben sumar exactamente 10000: si no, SPLIT_PERCENT_MISMATCH", () => {
    expect(codeOf(() => computeSplit(1000, percent(5000, 4999), order))).toBe("SPLIT_PERCENT_MISMATCH");
    expect(codeOf(() => computeSplit(1000, percent(5000, 5001), order))).toBe("SPLIT_PERCENT_MISMATCH");
  });

  it("guarda los puntos introducidos para poder reeditarlos", () => {
    expect(computeSplit(1000, percent(2500, 7500), order)).toEqual([
      { memberId: "m01", amountCents: 250, inputValue: 2500 },
      { memberId: "m02", amountCents: 750, inputValue: 7500 },
    ]);
  });

  it("admite un 0 % y rechaza valores negativos, decimales o por encima de 10000", () => {
    expect(computeSplit(999, percent(0, 10_000), order).map((part) => part.amountCents)).toEqual([0, 999]);
    expect(codeOf(() => computeSplit(1000, percent(-1, 10_001), order))).toBe("SPLIT_INVALID");
    expect(codeOf(() => computeSplit(1000, percent(33.5, 9966.5), order))).toBe("SPLIT_INVALID");
  });
});

describe("RF-GAS-14: pesos", () => {
  const order = members(3);
  const shares = (...weights: number[]): SplitInput => ({ strategy: "SHARES", participants: weights.map((value, index) => ({ memberId: order[index] as string, value })) });

  it("cada parte es proporcional a su peso y conserva el peso introducido", () => {
    expect(computeSplit(900, shares(2, 1), order)).toEqual([
      { memberId: "m01", amountCents: 600, inputValue: 2 },
      { memberId: "m02", amountCents: 300, inputValue: 1 },
    ]);
  });

  it("el peso es un entero >= 1", () => {
    expect(codeOf(() => computeSplit(900, shares(0, 1), order))).toBe("SPLIT_INVALID");
    expect(codeOf(() => computeSplit(900, shares(1.5, 1), order))).toBe("SPLIT_INVALID");
    expect(codeOf(() => computeSplit(900, shares(1001, 1), order))).toBe("SPLIT_INVALID");
  });
});

describe("RF-GAS-15: favor para alguien", () => {
  it("todo el gasto es del beneficiario; sin beneficiario o con más de uno, SPLIT_INVALID", () => {
    expect(computeSplit(1000, { strategy: "EXCLUSIVE", participants: [{ memberId: "m02" }] }, members(2))).toEqual([{ memberId: "m02", amountCents: 1000, inputValue: null }]);
    expect(codeOf(() => computeSplit(1000, { strategy: "EXCLUSIVE", participants: [] }, members(2)))).toBe("SPLIT_INVALID");
    expect(codeOf(() => computeSplit(1000, { strategy: "EXCLUSIVE", participants: [{ memberId: "m01" }, { memberId: "m02" }] }, members(2)))).toBe("SPLIT_INVALID");
  });
});

describe("RF-GAS-16: céntimo sobrante determinista", () => {
  it("los céntimos sobrantes van a los primeros miembros en orden canónico, lleguen en el orden que lleguen", () => {
    const order = members(3);
    const forwards = computeSplit(1000, { strategy: "EQUAL", participants: order.map((memberId) => ({ memberId })) }, order);
    const backwards = computeSplit(1000, { strategy: "EQUAL", participants: [...order].reverse().map((memberId) => ({ memberId })) }, order);
    expect(forwards.map((part) => part.amountCents)).toEqual([334, 333, 333]);
    expect(backwards).toEqual(forwards);
  });

  it("el orden canónico es joinedAt ascendente y, a igualdad, memberId ascendente", () => {
    const ordered = canonicalMemberOrder([
      { id: "c", joinedAt: "2026-01-02T00:00:00.000Z" },
      { id: "b", joinedAt: "2026-01-01T00:00:00.000Z" },
      { id: "a", joinedAt: "2026-01-01T00:00:00.000Z" },
      { id: "d", joinedAt: new Date("2025-12-31T23:59:59.999Z") },
    ]);
    expect(ordered.map((member) => member.id)).toEqual(["d", "a", "b", "c"]);
  });

  it("en pesos y porcentajes, a igualdad de resto gana quien va antes en el orden canónico", () => {
    const order = members(3);
    const input: SplitInput = { strategy: "SHARES", participants: [{ memberId: "m03", value: 1 }, { memberId: "m02", value: 1 }, { memberId: "m01", value: 1 }] };
    expect(computeSplit(100, input, order).map((part) => [part.memberId, part.amountCents])).toEqual([["m01", 34], ["m02", 33], ["m03", 33]]);
  });

  it("RF-GAS-16 CA4: el desempate no rota entre gastos y el sesgo acumulado de cada miembro es menor que un céntimo por gasto", () => {
    const order = members(3);
    const equal: SplitInput = { strategy: "EQUAL", participants: order.map((memberId) => ({ memberId })) };
    const next = generator(20261211);
    const totals = Array.from({ length: 360 }, () => 1 + next(20_000));
    // Desviación acumulada (en tercios de céntimo, para no usar coma flotante) frente a la parte exacta.
    const bias = new Map(order.map((memberId) => [memberId, 0]));
    for (const total of totals) {
      const parts = computeSplit(total, equal, order);
      // Siempre los primeros en orden canónico: `total mod 3` céntimos de más, sin rotar.
      expect(parts.map((part) => part.amountCents - Math.floor(total / 3))).toEqual(order.map((_, index) => (index < total % 3 ? 1 : 0)));
      for (const part of parts) bias.set(part.memberId, (bias.get(part.memberId) ?? 0) + part.amountCents * 3 - total);
    }
    const first = bias.get(order[0] as string) ?? 0;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(totals.length * 3);
    expect([...bias.values()].reduce((sum, value) => sum + value, 0)).toBe(0);
  });

  it("propiedad: Σ partes = importe y ninguna parte es negativa, de 1 a 20 participantes y con todas las estrategias", () => {
    const next = generator(20261209);
    for (let size = 1; size <= 20; size += 1) {
      const order = members(size);
      for (let round = 0; round < 60; round += 1) {
        const amountCents = round === 0 ? 1 : round === 1 ? MAX_AMOUNT_CENTS : 1 + next(round % 2 === 0 ? 500 : 5_000_000);
        const weights = order.map(() => 1 + next(9));
        // Porcentajes que suman 10000 y cantidades que suman el importe: a partir de pesos al azar.
        const points = computeSplit(10_000, { strategy: "SHARES", participants: order.map((memberId, index) => ({ memberId, value: weights[index] })) }, order).map((part) => part.amountCents);
        const amounts = computeSplit(amountCents, { strategy: "SHARES", participants: order.map((memberId, index) => ({ memberId, value: weights[index] })) }, order).map((part) => part.amountCents);
        const inputs: Record<(typeof SUPPORTED_SPLIT_STRATEGIES)[number], SplitInput> = {
          EQUAL: { strategy: "EQUAL", participants: order.map((memberId) => ({ memberId })) },
          SHARES: { strategy: "SHARES", participants: order.map((memberId, index) => ({ memberId, value: weights[index] })) },
          PERCENT: { strategy: "PERCENT", participants: order.map((memberId, index) => ({ memberId, value: points[index] })) },
          CUSTOM: { strategy: "CUSTOM", participants: order.map((memberId, index) => ({ memberId, value: amounts[index] })) },
          EXCLUSIVE: { strategy: "EXCLUSIVE", participants: [{ memberId: order[next(size)] as string }] },
        };
        for (const strategy of SUPPORTED_SPLIT_STRATEGIES) {
          const parts = computeSplit(amountCents, inputs[strategy], order);
          expect(sum(parts.map((part) => part.amountCents)), `${strategy} ${amountCents} entre ${size}`).toBe(amountCents);
          expect(parts.every((part) => Number.isSafeInteger(part.amountCents) && part.amountCents >= 0)).toBe(true);
          // Determinista: la misma entrada, barajada, da la misma salida.
          const shuffled = { ...inputs[strategy], participants: [...inputs[strategy].participants].reverse() };
          expect(computeSplit(amountCents, shuffled, order)).toEqual(parts);
          // Y reaplicar la estrategia a otro importe también cuadra.
          const other = 1 + next(900_000);
          const again = recalculateSplit(other, strategy, parts.map((part) => ({ ...part, active: true })));
          expect(sum(again.map((part) => part.amountCents)), `recalcular ${strategy}`).toBe(other);
          expect(again.every((part) => part.amountCents >= 0)).toBe(true);
        }
      }
    }
    // Plazo propio: son 1200 repartos con todas las estrategias (0,2 s a solas y hasta 2,1 s en el CI).
  }, 30_000);
});

describe("RF-GAS-17: recalcular al cambiar el importe", () => {
  const stored = (amounts: number[], extra: Partial<StoredSplitPart> = {}): StoredSplitPart[] =>
    amounts.map((amountCents, index) => ({ memberId: `m${index + 1}`, amountCents, inputValue: null, active: true, ...extra }));

  it("EXCLUSIVE: si el beneficiario ya no es miembro activo, SPLIT_REQUIRED en vez de caer a partes iguales", () => {
    expect(codeOf(() => recalculateSplit(500, "EXCLUSIVE", stored([1000], { active: false })))).toBe("SPLIT_REQUIRED");
  });

  it("los demás repartos conservan a sus participantes aunque ya no estén en el hogar", () => {
    const parts = recalculateSplit(301, "EQUAL", [
      { memberId: "m1", amountCents: 100, inputValue: null, active: true },
      { memberId: "m2", amountCents: 100, inputValue: null, active: false },
      { memberId: "m3", amountCents: 100, inputValue: null, active: true },
    ]);
    expect(parts.map((part) => [part.memberId, part.amountCents])).toEqual([["m1", 101], ["m2", 100], ["m3", 100]]);
  });

  it("una estrategia que no se sabe reaplicar (ITEMIZED sin líneas, una desconocida) o sin valores guardados exige enviar el reparto", () => {
    expect(codeOf(() => recalculateSplit(500, "ITEMIZED", stored([100, 200])))).toBe("SPLIT_REQUIRED");
    expect(codeOf(() => recalculateSplit(500, "ALGO_NUEVO", stored([100, 200])))).toBe("SPLIT_REQUIRED");
    expect(codeOf(() => recalculateSplit(500, "SHARES", stored([100, 200])))).toBe("SPLIT_REQUIRED");
    expect(codeOf(() => recalculateSplit(500, "EQUAL", []))).toBe("SPLIT_REQUIRED");
  });
});

describe("RF-GAS-17 (propiedades): recalcular A → B → A", () => {
  /** Las partes de vuelta como entrada del siguiente recálculo, todos activos. */
  const asStored = (parts: ReadonlyArray<{ memberId: string; amountCents: number; inputValue: number | null }>): StoredSplitPart[] => parts.map((part) => ({ ...part, active: true }));

  it("EQUAL, PERCENT, SHARES y EXCLUSIVE vuelven exactamente al reparto de origen: solo dependen de los participantes y de los valores guardados", () => {
    const next = generator(1717);
    for (let size = 1; size <= 8; size += 1) {
      const order = members(size);
      for (let round = 0; round < 80; round += 1) {
        const a = 1 + next(500_000);
        const b = 1 + next(round % 2 === 0 ? 300 : 900_000);
        const weights = order.map(() => 1 + next(9));
        const points = computeSplit(10_000, { strategy: "SHARES", participants: order.map((memberId, index) => ({ memberId, value: weights[index] })) }, order).map((part) => part.amountCents);
        const inputs: SplitInput[] = [
          { strategy: "EQUAL", participants: order.map((memberId) => ({ memberId })) },
          { strategy: "SHARES", participants: order.map((memberId, index) => ({ memberId, value: weights[index] })) },
          { strategy: "PERCENT", participants: order.map((memberId, index) => ({ memberId, value: points[index] })) },
          { strategy: "EXCLUSIVE", participants: [{ memberId: order[next(size)] as string }] },
        ];
        for (const input of inputs) {
          const origin = computeSplit(a, input, order);
          const there = recalculateSplit(b, input.strategy, asStored(origin));
          const back = recalculateSplit(a, input.strategy, asStored(there));
          expect(back, `${input.strategy} ${a} → ${b} → ${a} entre ${size}`).toEqual(origin);
        }
      }
    }
  });

  it("CUSTOM vuelve exactamente al reparto de origen: reescala siempre desde lo tecleado, que se conserva (calc-8, D7)", () => {
    const next = generator(1718);
    for (let size = 1; size <= 8; size += 1) {
      const order = members(size);
      for (let round = 0; round < 80; round += 1) {
        const a = 1 + next(500_000);
        const b = 1 + next(round % 2 === 0 ? 300 : 900_000);
        const amounts = computeSplit(a, { strategy: "SHARES", participants: order.map((memberId) => ({ memberId, value: 1 + next(9) })) }, order).map((part) => part.amountCents);
        const origin = computeSplit(a, { strategy: "CUSTOM", participants: order.map((memberId, index) => ({ memberId, value: amounts[index] })) }, order);
        const there = recalculateSplit(b, "CUSTOM", asStored(origin));
        const back = recalculateSplit(a, "CUSTOM", asStored(there));
        expect(back, `${a} → ${b} → ${a} entre ${size}`).toEqual(origin);
        // Varios saltos seguidos tampoco se alejan: cada uno parte de lo tecleado.
        const c = 1 + next(900_000);
        expect(recalculateSplit(a, "CUSTOM", asStored(recalculateSplit(c, "CUSTOM", asStored(there)))), `${a} → ${b} → ${c} → ${a}`).toEqual(origin);
      }
    }
  });

  it("CUSTOM 3,33 / 3,33 / 3,34 → 0,01 → 10,00 vuelve a 3,33 / 3,33 / 3,34 (antes quedaba 0 / 0 / 10,00)", () => {
    const origin = computeSplit(1000, { strategy: "CUSTOM", participants: [{ memberId: "m01", value: 333 }, { memberId: "m02", value: 333 }, { memberId: "m03", value: 334 }] }, members(3));
    expect(origin.map((part) => part.inputValue)).toEqual([333, 333, 334]);
    // 10,00 → 0,01: solo queda un céntimo, que se lleva el mayor resto; lo tecleado no cambia.
    const there = recalculateSplit(1, "CUSTOM", asStored(origin));
    expect(there.map((part) => [part.amountCents, part.inputValue])).toEqual([[0, 333], [0, 333], [1, 334]]);
    // 0,01 → 10,00: de vuelta al reparto de origen.
    const back = recalculateSplit(1000, "CUSTOM", asStored(there));
    expect(back).toEqual(origin);
    for (const [parts, total] of [[there, 1], [back, 1000]] as const) {
      expect(sum(parts.map((part) => part.amountCents))).toBe(total);
      expect(parts.every((part) => part.amountCents >= 0)).toBe(true);
    }
  });

  it("CUSTOM guardado sin lo tecleado (gastos anteriores): el primer recálculo parte de las partes, que quedan como tecleadas, y desde ahí A → B → A vuelve", () => {
    const legacy: StoredSplitPart[] = [
      { memberId: "m01", amountCents: 333, inputValue: null, active: true },
      { memberId: "m02", amountCents: 333, inputValue: null, active: true },
      { memberId: "m03", amountCents: 334, inputValue: null, active: true },
    ];
    const there = recalculateSplit(1, "CUSTOM", legacy);
    expect(there.map((part) => [part.amountCents, part.inputValue])).toEqual([[0, 333], [0, 333], [1, 334]]);
    expect(recalculateSplit(1000, "CUSTOM", asStored(there)).map((part) => part.amountCents)).toEqual([333, 333, 334]);
  });
});

describe("RF-GAS-18, RF-GAS-20: reparto predeterminado del hogar", () => {
  const profiles = [
    { memberId: "ana", includeInDefaultSplit: true, defaultShares: 2 },
    { memberId: "luis", includeInDefaultSplit: true, defaultShares: 2 },
    { memberId: "peque", includeInDefaultSplit: false, defaultShares: 1 },
  ];

  it("EQUAL entre los miembros marcados «incluir por defecto»: el niño sin cuenta queda fuera", () => {
    const split = defaultSplit("EQUAL", profiles);
    expect(split).toEqual({ strategy: "EQUAL", participants: [{ memberId: "ana" }, { memberId: "luis" }] });
    expect(computeSplit(1001, split, ["ana", "luis", "peque"]).map((part) => part.amountCents)).toEqual([501, 500]);
  });

  it("SHARES con el peso por defecto de cada perfil", () => {
    const everyone = profiles.map((profile) => ({ ...profile, includeInDefaultSplit: true }));
    const split = defaultSplit("SHARES", everyone);
    expect(computeSplit(1000, split, ["ana", "luis", "peque"])).toEqual([
      { memberId: "ana", amountCents: 400, inputValue: 2 },
      { memberId: "luis", amountCents: 400, inputValue: 2 },
      { memberId: "peque", amountCents: 200, inputValue: 1 },
    ]);
  });

  it("si nadie entra por defecto no se inventa un reparto: SPLIT_REQUIRED", () => {
    expect(codeOf(() => defaultSplit("EQUAL", profiles.map((profile) => ({ ...profile, includeInDefaultSplit: false }))))).toBe("SPLIT_REQUIRED");
  });
});

describe("entradas no válidas", () => {
  it("el importe es un entero de céntimos entre 1 y 99 999 999", () => {
    const split: SplitInput = { strategy: "EQUAL", participants: [{ memberId: "m01" }] };
    for (const amount of [0, -1, 1.5, MAX_AMOUNT_CENTS + 1, Number.NaN]) {
      expect(() => computeSplit(amount, split, members(1))).toThrow(RangeError);
      expect(() => recalculateSplit(amount, "EQUAL", [{ memberId: "m01", amountCents: 1, inputValue: null, active: true }])).toThrow(RangeError);
    }
  });

  it("sin participantes, SPLIT_INVALID", () => {
    expect(codeOf(() => computeSplit(100, { strategy: "EQUAL", participants: [] }, members(2)))).toBe("SPLIT_INVALID");
  });
});

describe("splitEqually", () => {
  it("reparte entre participantes ya ordenados y rechaza entradas no válidas", () => {
    expect(splitEqually(1001, ["a", "b"]).map((part) => part.amountCents)).toEqual([501, 500]);
    expect(() => splitEqually(0, ["a"])).toThrow(RangeError);
    expect(() => splitEqually(100, [])).toThrow(RangeError);
    expect(() => splitEqually(100, ["a", "a"])).toThrow(RangeError);
  });
});
