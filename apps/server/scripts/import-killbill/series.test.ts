// Series recurrentes al repetir la importación (docs/spec/07-migracion-desde-killbill.md, 8.3), sin bases de datos.
import { describe, expect, it } from "vitest";
import { mergeRow } from "./fogarr-changes";
import type { Row } from "./plan";
import { anchorOf, matchOccurrences, pendingDate, seriesParts, type TargetOccurrence } from "./series";
import type { ImportState } from "./types";

const OLD = new Date("2026-01-01T00:00:00.000Z");
const LATER = new Date("2026-07-01T00:00:00.000Z");
const series = (values: Partial<Row> = {}): Row => ({
  id: "s1", householdId: "h1", description: "Alquiler", amountCents: 1000, categoryId: "c1", paidByMemberId: "a", splitStrategy: "CUSTOM", notes: null, allParticipants: false, tagIds: ["t1", "t2"],
  unit: "MONTH", every: 1, anchorDay: 5, startDate: "2026-01-05", endDate: null, nextRunDate: "2026-07-05", status: "ACTIVE", failureCode: null, failedAt: null, updatedAt: OLD, parts: "a:600,b:400", ...values,
});
function state(planned: Row | null): ImportState {
  const baseline = planned ? { expenses_recurring_series: { s1: mergeRow("expenses_recurring_series", planned, undefined, null).baseline } } : undefined;
  return { toolVersion: 1, importedAt: "2026-06-01T00:00:00.000Z", source: { lastMigration: "", counts: {}, maxUpdatedAt: {} }, counts: { core_household: 1 }, ids: { core_household: ["h1"] }, ...(baseline ? { baseline } : {}) };
}
const merge = (incoming: Partial<Row>, current: Partial<Row>, previous = state(series())) => mergeRow("expenses_recurring_series", series(incoming), series({ updatedAt: LATER, ...current }), previous);

describe("series: campo a campo", () => {
  it("RF-GAS-59 CA2: el importe, la estrategia y las partes son un solo dato: nunca se mezclan los de un lado con los del otro", () => {
    const theirs = { amountCents: 3000, allParticipants: false, splitStrategy: "PERCENT", parts: "a:1500:5000,b:1500:5000" };
    for (const mine of [{ amountCents: 1200, parts: "a:800,b:400" }, { parts: "a:500,b:500" }, { amountCents: 1000, splitStrategy: "EQUAL", allParticipants: true, parts: "" }]) {
      const { row, kept } = merge({ ...theirs, description: "Alquiler piso" }, mine);
      const { amountCents, splitStrategy, allParticipants, parts } = series(mine);
      expect(row).toMatchObject({ amountCents, splitStrategy, allParticipants, parts, description: "Alquiler piso" });
      expect(kept.map((item) => item.field)).toEqual(["split"]);
    }
    expect(merge(theirs, {}).row).toMatchObject(theirs);
  });

  it("RF-GAS-59 CA2: la regla, el ancla, la próxima fecha y la de fin son un solo dato", () => {
    const mine = { every: 2, startDate: "2026-08-05", firstDate: "2026-01-05", nextRunDate: "2026-08-05", endDate: "2027-08-05", anchorDay: 5 };
    const { row, kept } = merge({ unit: "YEAR", nextRunDate: "2027-01-10", anchorDay: 10, startDate: "2026-01-10" }, mine);
    expect(row).toMatchObject({ unit: "MONTH", ...mine });
    expect(kept.map((item) => item.field)).toEqual(["schedule"]);
  });

  it("RF-GAS-59 CA2: que el trabajo adelante la próxima fecha no es un cambio de nadie; pausarla o terminarla sí, y no revive", () => {
    expect(merge({}, { nextRunDate: "2026-09-05" }).kept).toEqual([]);
    for (const previous of [state(series()), state(null), null]) {
      for (const status of ["PAUSED", "ENDED"]) expect(merge({}, { status }, previous as ImportState).row["status"]).toBe(status);
    }
  });

  it("RF-GAS-59 CA2: el orden de las etiquetas y de las partes no es un cambio", () => {
    expect(merge({ tagIds: ["t1"] }, { tagIds: ["t2", "t1"] })).toMatchObject({ kept: [], row: { tagIds: ["t1"] } });
    const [a, b] = [{ memberId: "a", amountCents: 1, inputValue: null }, { memberId: "b", amountCents: 2, inputValue: 7 }];
    expect(seriesParts({ splitStrategy: "CUSTOM" }, [b, a])).toBe(seriesParts({ splitStrategy: "CUSTOM" }, [a, { ...b, inputValue: 2 }]));
    expect(seriesParts({ splitStrategy: "SHARES" }, [a, b])).not.toBe(seriesParts({ splitStrategy: "SHARES" }, [a, { ...b, inputValue: 2 }]));
  });
});

describe("pendingDate", () => {
  const monthly = { unit: "MONTH", every: 1, startDate: "2026-01-05", anchorDay: 5, endDate: null } as const;
  const theirs = { unit: "MONTH", nextRunDate: "2026-07-05" } as const;
  it("RF-GAS-59 CA6: con la regla de killbill es su próxima fecha, o la siguiente si ya tiene gasto: ni huecos ni repetidos", () => {
    expect(pendingDate(monthly, theirs, null, new Set())).toBe("2026-07-05");
    expect(pendingDate(monthly, theirs, null, new Set(["2026-06-05", "2026-07-05", "2026-08-05"]))).toBe("2026-09-05");
    // Solo se salta lo que de verdad existe: un gasto en otra fecha no tapa el que falta.
    expect(pendingDate(monthly, theirs, null, new Set(["2026-07-09", "2026-08-05"]))).toBe("2026-07-05");
  });
  it("RF-GAS-59 CA6 · RF-GAS-52: con otra regla puesta en fogarr, la primera fecha suya posterior al último gasto de killbill", () => {
    const every2 = { ...monthly, every: 2, startDate: "2026-02-05" } as const;
    expect(pendingDate(every2, theirs, "2026-02-05", new Set())).toBe("2026-08-05");
    expect(pendingDate(every2, theirs, "2026-10-05", new Set())).toBe("2026-10-05");
    expect(pendingDate({ ...every2, unit: "WEEK", anchorDay: null }, { unit: "MONTH", nextRunDate: "2026-03-05" }, "2026-02-05", new Set())).toBe("2026-02-19");
    expect(pendingDate(every2, { unit: "YEAR", nextRunDate: "2027-03-01" }, "2026-02-05", new Set())).toBe("2026-04-05");
  });
  it("RF-GAS-59 CA6 · RF-GAS-52: killbill pasa del 31 de enero al 3 de marzo; con una regla de fogarr, ese mes no se cobra otra vez", () => {
    const last = { unit: "MONTH", every: 1, startDate: "2026-12-31", anchorDay: 31, endDate: "2027-12-31" } as const;
    expect(pendingDate(last, { unit: "MONTH", nextRunDate: "2027-04-03" }, "2027-01-31", new Set())).toBe("2027-04-30");
    expect(pendingDate(last, { unit: "MONTH", nextRunDate: "2027-04-03" }, "2027-01-31", new Set(["2027-01-31", "2027-03-03"]))).toBe("2027-04-30");
    // Pero el de febrero no lo ha creado nadie.
    expect(pendingDate(last, { unit: "MONTH", nextRunDate: "2027-03-03" }, "2027-01-31", new Set(["2026-12-31", "2027-01-31"]))).toBe("2027-02-28");
    expect(pendingDate({ ...last, unit: "YEAR", startDate: "2024-02-29", anchorDay: 29, endDate: null }, { unit: "YEAR", nextRunDate: "2027-01-10" }, "2026-02-28", new Set())).toBe("2027-02-28");
  });
  it("RF-GAS-59 CA6: si la próxima de killbill no cae en el calendario de la plantilla, manda la próxima", () => {
    expect(anchorOf({ unit: "YEAR", every: 1, startDate: "2025-03-10", anchorDay: 20 }, "2027-06-20")).toEqual({ startDate: "2027-06-20", firstDate: "2025-03-10" });
    expect(anchorOf({ unit: "WEEK", every: 1, startDate: "2026-11-02", anchorDay: null }, "2027-01-07")).toEqual({ startDate: "2027-01-07", firstDate: "2026-11-02" });
    expect(anchorOf({ unit: "MONTH", every: 1, startDate: "2026-11-01", anchorDay: 1 }, "2027-01-01")).toEqual({ startDate: "2026-11-01", firstDate: null });
  });
  it("RF-GAS-59 CA6 · RF-GAS-52: si con su fecha de fin no queda ninguna, nulo", () => {
    expect(pendingDate({ ...monthly, endDate: "2026-06-05" }, theirs, "2026-05-05", new Set())).toBeNull();
    expect(pendingDate({ ...monthly, endDate: "2026-07-05" }, theirs, "2026-07-05", new Set(["2026-07-05"]))).toBeNull();
  });
});

describe("matchOccurrences", () => {
  const row = (id: string, date: string | null, amount = 1000): Row => ({ id, householdId: "h1", seriesId: "s1", occurrenceDate: date, amountCents: amount, paidByMemberId: "a" });
  const parts = (id: string, amount = 1000): Row[] => [{ id: `${id}a`, expenseId: id, memberId: "a", amountCents: amount - 400 }, { id: `${id}b`, expenseId: id, memberId: "b", amountCents: 400 }];
  const mine = (id: string, date: string, extra: Partial<TargetOccurrence> = {}): TargetOccurrence => ({ id, householdId: "h1", seriesId: "s1", occurrenceDate: date, amountCents: 1000, paidByMemberId: "a", shares: "a:600,b:400", touched: false, ...extra });
  const match = (planned: Row[], existing: TargetOccurrence[], imported: string[] = []) =>
    matchOccurrences({ expenses_expense: planned, expenses_split: planned.flatMap((item) => parts(item.id, Number(item["amountCents"]))), expenses_recurring_series: [series()] }, existing, new Set(imported));

  it("RF-GAS-59 CA2 · RF-GAS-51 CA3: el mismo gasto se queda una vez; distinto, tocado o ya fuera de killbill, lo decide una persona", () => {
    const planned = [row("k1", "2026-07-05")];
    expect(match(planned, [mine("f1", "2026-07-05")])).toEqual({ replaced: [{ id: "f1", killbill: "k1", householdId: "h1" }], conflicts: [], released: [], extra: [] });
    for (const [extra, imported, reason] of [
      [{ amountCents: 1200, shares: "a:800,b:400" }, [], "distinto"],
      [{ shares: "a:500,b:500" }, [], "distinto"],
      [{ paidByMemberId: "b" }, [], "distinto"],
      [{ touched: true }, [], "tocado"],
      [{}, ["f1"], "ya no está en killbill"],
    ] as const) {
      const result = match(planned, [mine("f1", "2026-07-05", extra)], [...imported]);
      expect(result.replaced).toEqual([]);
      expect(result.conflicts.map((item) => item.reason)).toEqual([reason]);
    }
  });

  it("RF-GAS-59 CA2: el gasto que solo ha creado fogarr se anota, y uno importado que cambia de fecha la suelta", () => {
    const { extra, released, replaced } = match([row("k1", "2026-07-05"), row("k2", "2026-08-05")], [mine("k2", "2026-07-05"), mine("f3", "2026-09-05"), mine("otra", "2026-07-05", { seriesId: "s2" })], ["k1", "k2"]);
    expect([extra.map((item) => item.id), released, replaced]).toEqual([["f3"], ["k2"], []]);
  });
});
