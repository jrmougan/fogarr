// Series recurrentes al repetir la importación (docs/spec/07-migracion-desde-killbill.md, 8.3), sin bases de datos.
import { describe, expect, it } from "vitest";
import { mergeRow } from "./fogarr-changes";
import type { Row } from "./plan";
import { keepProgress, matchOccurrences, seriesParts, type TargetOccurrence } from "./series";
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

describe("keepProgress", () => {
  const next = (incoming: Partial<Row>, current: Partial<Row>) => {
    const row = series(incoming);
    keepProgress(row, series(current));
    return [row["nextRunDate"], row["anchorDay"]];
  };
  it("RF-GAS-59 CA2 · RF-GAS-51: la próxima fecha no retrocede, y llega la de killbill si va por delante", () => {
    expect(next({}, { nextRunDate: "2026-09-05" })).toEqual(["2026-09-05", 5]);
    expect(next({ nextRunDate: "2026-10-05" }, {})).toEqual(["2026-10-05", 5]);
  });
  it("RF-GAS-51: una serie del 31 que killbill ha dejado en el 28 sigue siendo del 31 si fogarr va por delante", () => {
    expect(next({ startDate: "2026-01-31", nextRunDate: "2026-02-28", anchorDay: 28 }, { startDate: "2026-01-31", nextRunDate: "2026-03-31", anchorDay: 31 })).toEqual(["2026-03-31", 31]);
  });
  it("RF-GAS-59 CA2: con otra regla de killbill, la primera fecha suya que no esté ya creada", () => {
    expect(next({ startDate: "2026-01-20", anchorDay: 20, nextRunDate: "2026-07-20" }, { nextRunDate: "2026-09-05" })).toEqual(["2026-09-20", 20]);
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
    expect(match(planned, [mine("f1", "2026-07-05")])).toEqual({ replaced: [{ id: "f1", killbill: "k1" }], conflicts: [], released: [], extra: [] });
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
