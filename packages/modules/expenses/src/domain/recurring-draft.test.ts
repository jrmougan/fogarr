import { describe, expect, it } from "vitest";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { checkExpenseDraft } from "./expense-draft";
import { dueOccurrences, isWithinBounds, nextOccurrenceAfter, occurrenceDate, recreateStartBounds, replacementAnchorDay } from "./recurring";
import { checkRecurrenceDraft, recreateDraft, recurringRecreateInput, recurringUpdateInput, type RecreateDraftContext } from "./recurring-draft";
import { draftToInput, previewSplit } from "./split-draft";
import type { RecurringSeries } from "./types";

const day = (value: string) => value as PlainDate;
const TODAY = day("2026-12-11");

function series(overrides: Partial<RecurringSeries> = {}): RecurringSeries {
  return {
    id: "s1",
    description: "Alquiler",
    amountCents: 90_000,
    currency: "EUR",
    categoryId: "home",
    paidByMemberId: "a",
    splitStrategy: "CUSTOM",
    allParticipants: false,
    splits: [
      { memberId: "a", amountCents: 60_000, inputValue: 60_000 },
      { memberId: "b", amountCents: 30_000, inputValue: 30_000 },
    ],
    notes: "Piso de la calle Real",
    tagIds: ["t1", "gone"],
    unit: "MONTH",
    every: 1,
    anchorDay: 7,
    startDate: "2026-09-07",
    endDate: null,
    nextRunDate: "2027-01-07",
    status: "ACTIVE",
    failureCode: null,
    failedAt: null,
    createdByMemberId: "a",
    createdAt: "2026-09-07T10:00:00.000Z",
    updatedAt: "2026-12-07T10:00:00.000Z",
    ...overrides,
  };
}

const context: RecreateDraftContext = { today: TODAY, activeMemberIds: ["a", "b", "c"], selfMemberId: "c", categoryIds: ["home", "other"], fallbackCategoryId: "other", tagIds: ["t1"] };

describe("«Terminar y crear otra igual»: borrador de la serie nueva", () => {
  it("RF-GAS-51 CA12: precarga descripción, importe, categoría, pagador, reparto, notas, etiquetas y regla, con la próxima fecha pendiente como inicio", () => {
    const draft = recreateDraft(series(), context);
    expect(draft.fields).toEqual({ description: "Alquiler", amountText: "900,00", date: "2027-01-07", categoryId: "home", paidByMemberId: "a", notes: "Piso de la calle Real", tagIds: ["t1"] });
    expect(draft.split).toEqual({ strategy: "CUSTOM", participants: ["a", "b"], values: { a: "600,00", b: "300,00" } });
    expect(draft).toMatchObject({ unit: "MONTH", every: 1, removedMemberIds: [], payerReplaced: false });
    expect(draft.bounds).toEqual({ min: "2027-01-07", max: "2028-01-07" });
  });

  it("RF-GAS-51 CA12: la serie nueva empieza justo después de la última ocurrencia creada, así que ninguna fecha se repite", () => {
    // La antigua creó 7 sep, 7 oct, 7 nov y 7 dic; su próxima pendiente es el 7 de enero.
    const old = { unit: "MONTH" as const, every: 1, startDate: day("2026-09-07"), status: "ACTIVE", nextRunDate: day("2026-09-07") };
    const created = dueOccurrences(old, TODAY).dates;
    expect(created).toEqual(["2026-09-07", "2026-10-07", "2026-11-07", "2026-12-07"]);
    const pending = nextOccurrenceAfter(old, created[created.length - 1] as PlainDate);
    const draft = recreateDraft(series({ nextRunDate: pending as string }), context);
    expect(draft.fields.date).toBe("2027-01-07");
    // Ninguna fecha anterior a la pendiente vale como inicio: todas tendrían ya su gasto.
    for (const date of created) expect(isWithinBounds(date, draft.bounds)).toBe(false);
    expect(isWithinBounds("2027-01-06", draft.bounds)).toBe(false);
    expect(isWithinBounds("2027-01-07", draft.bounds)).toBe(true);
  });

  it("RF-GAS-52 CA1, RF-GAS-51 CA12: de una serie en pausa se propone la primera fecha de hoy en adelante, no lo que tocó en la pausa; hoy, si ya pasó su fecha de fin", () => {
    const start = (overrides: Partial<RecurringSeries>) => {
      const draft = recreateDraft(series(overrides), context);
      expect(isWithinBounds(draft.fields.date, draft.bounds)).toBe(true);
      return recurringRecreateInput(draft.fields, { amountCents: 1, split: null, unit: draft.unit, every: draft.every }).startDate;
    };
    expect(start({ status: "PAUSED", nextRunDate: "2026-10-07" })).toBe("2027-01-07");
    expect(start({ status: "PAUSED", nextRunDate: "2027-03-07" })).toBe("2027-03-07");
    expect(start({ status: "PAUSED", nextRunDate: "2026-10-07", endDate: "2026-12-31" })).toBe(TODAY);
    // Una activa atascada sigue empezando en su fecha pendiente.
    expect(start({ status: "ACTIVE", nextRunDate: "2026-10-07" })).toBe("2026-10-07");
  });

  it("RF-GAS-51 CA12: la primera fecha puede retrasarse hasta un año, y si la serie estaba atascada en el pasado, empezar en esa fecha pasada", () => {
    expect(recreateStartBounds(day("2027-01-07"), TODAY)).toEqual({ min: "2027-01-07", max: "2028-01-07" });
    // Atascada desde octubre (CA10): puede empezar en octubre (el trabajo crea las atrasadas) y como mucho un año después de hoy.
    expect(recreateStartBounds(day("2026-10-07"), TODAY)).toEqual({ min: "2026-10-07", max: "2027-12-11" });
    expect(isWithinBounds("2027-13-01", { min: day("2026-01-01"), max: day("2028-01-01") })).toBe(false);
  });

  it("RF-GAS-51 CA12: la primera fecha se comprueba con los límites de la serie, no con el día de margen de un gasto", () => {
    const draft = recreateDraft(series(), context);
    const check = (date: string) => checkExpenseDraft({ ...draft.fields, date }, { today: TODAY, split: null, dateBounds: draft.bounds }).problems.date;
    // Un mes por delante no valdría como fecha de un gasto, pero sí como inicio de la serie.
    expect(check("2027-01-07")).toBeUndefined();
    expect(check("2027-03-01")).toBeUndefined();
    expect(check("2027-01-06")).toBe("INVALID_START_DATE");
    expect(check("2028-01-08")).toBe("INVALID_START_DATE");
    expect(check("")).toBe("INVALID_START_DATE");
  });

  it("RF-GAS-51 CA12 y CA10: quien ya no es miembro no se precarga: el pagador pasa a quien abre el formulario y los participantes que salieron se quitan", () => {
    const draft = recreateDraft(series({ paidByMemberId: "b" }), { ...context, activeMemberIds: ["a", "c"] });
    expect(draft.payerReplaced).toBe(true);
    expect(draft.fields.paidByMemberId).toBe("c");
    expect(draft.removedMemberIds).toEqual(["b"]);
    expect(draft.split).toEqual({ strategy: "CUSTOM", participants: ["a"], values: { a: "600,00" } });
    // Lo que queda ya no suma el importe: el formulario no deja guardar hasta corregirlo.
    expect(previewSplit(90_000, draft.split!, ["a", "c"]).error).toBe("SPLIT_SUM_MISMATCH");
  });

  it("RF-GAS-51 CA12 y CA6: una serie «todos» se precarga sin lista; PERCENT y SHARES conservan lo tecleado; una categoría que ya no existe pasa a la de reserva", () => {
    expect(recreateDraft(series({ allParticipants: true, splitStrategy: "EQUAL", splits: [] }), context).split).toBeNull();
    const shares = recreateDraft(series({ splitStrategy: "SHARES", splits: [{ memberId: "a", amountCents: 60_000, inputValue: 2 }, { memberId: "b", amountCents: 30_000, inputValue: 1 }] }), context);
    expect(shares.split).toEqual({ strategy: "SHARES", participants: ["a", "b"], values: { a: "2", b: "1" } });
    const percent = recreateDraft(series({ splitStrategy: "PERCENT", splits: [{ memberId: "a", amountCents: 60_000, inputValue: 6667 }, { memberId: "b", amountCents: 30_000, inputValue: 3333 }] }), context);
    expect(percent.split?.values).toEqual({ a: "66,67", b: "33,33" });
    expect(recreateDraft(series({ categoryId: "deleted" }), context).fields.categoryId).toBe("other");
    expect(recreateDraft(series({ unit: "WEEK", every: 2 }), context)).toMatchObject({ unit: "WEEK", every: 2 });
  });

  it("RF-GAS-51 CA12: la entrada de la API lleva el contenido corregido, la regla y la primera fecha; sin reparto, va sin `split`", () => {
    const draft = recreateDraft(series(), context);
    const split = draftToInput({ ...draft.split!, values: { a: "500,00", b: "500,00" } });
    const fields = { ...draft.fields, description: " Alquiler 2027 ", amountText: "1000,00", notes: "  " };
    expect(recurringRecreateInput(fields, { amountCents: 100_000, split, unit: "MONTH", every: 1 })).toEqual({
      description: "Alquiler 2027",
      amountCents: 100_000,
      categoryId: "home",
      paidByMemberId: "a",
      notes: null,
      tagIds: ["t1"],
      unit: "MONTH",
      every: 1,
      startDate: "2027-01-07",
      split: { strategy: "CUSTOM", participants: [{ memberId: "a", value: 50_000 }, { memberId: "b", value: 50_000 }] },
    });
    expect(recurringRecreateInput(fields, { amountCents: 100_000, split: null, unit: "YEAR", every: 1 })).not.toHaveProperty("split");
  });

  it("RF-GAS-51 CA12 (anexo A.7): la serie del 31 sustituida cuando su próxima fecha es el 28 de febrero sigue siendo del 31, sin deriva", () => {
    const old = { unit: "MONTH" as const, every: 1, startDate: day("2026-10-31"), anchorDay: 31 };
    const pending = nextOccurrenceAfter(old, day("2027-01-31"));
    expect(pending).toBe("2027-02-28");
    const anchorDay = replacementAnchorDay(old, "MONTH", pending as PlainDate);
    expect(anchorDay).toBe(31);
    const replacement = { unit: "MONTH" as const, every: 1, startDate: pending as PlainDate, anchorDay };
    expect([0, 1, 2, 3].map((index) => occurrenceDate(replacement, index))).toEqual(["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
    // Las mismas fechas que habría creado la antigua: nada se adelanta ni se duplica.
    expect([4, 5, 6, 7].map((index) => occurrenceDate(old, index))).toEqual(["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
    // Anual del 29 de febrero: vuelve al 29 en el bisiesto.
    const leap = { unit: "YEAR" as const, every: 1, startDate: day("2024-02-29"), anchorDay: 29 };
    const leapAnchor = replacementAnchorDay(leap, "YEAR", day("2027-02-28"));
    expect(occurrenceDate({ unit: "YEAR", every: 1, startDate: day("2027-02-28"), anchorDay: leapAnchor }, 1)).toBe("2028-02-29");
  });

  it("RF-GAS-51 CA12: con otra fecha que la antigua no tenía, otra periodicidad o semanal, el ancla es el día de la primera fecha", () => {
    const old = { unit: "MONTH" as const, every: 1, startDate: day("2026-10-31"), anchorDay: 31 };
    expect(replacementAnchorDay(old, "MONTH", day("2027-03-05"))).toBe(5);
    expect(replacementAnchorDay(old, "MONTH", day("2027-04-30"))).toBe(31);
    expect(replacementAnchorDay(old, "MONTH", day("2027-04-29"))).toBe(29);
    expect(replacementAnchorDay(old, "YEAR", day("2027-02-28"))).toBe(28);
    expect(replacementAnchorDay(old, "WEEK", day("2027-02-28"))).toBeNull();
    // Sin ancla mayor, las fechas son las de siempre.
    expect(occurrenceDate({ unit: "MONTH", every: 1, startDate: day("2027-01-31"), anchorDay: 31 }, 1)).toBe("2027-02-28");
  });
});

describe("editar una serie: su regla y la entrada de la API", () => {
  it("RF-GAS-52: «cada N» es un entero de 1 a 99 y la fecha de fin, opcional, no puede ser anterior a la próxima", () => {
    const next = "2027-01-07";
    expect(checkRecurrenceDraft({ everyText: "2", endDate: "" }, next)).toEqual({ every: 2, problems: {}, valid: true });
    expect(checkRecurrenceDraft({ everyText: " 99 ", endDate: next }, next)).toMatchObject({ every: 99, valid: true });
    for (const everyText of ["", "0", "100", "1,5", "-1", "1e1"]) {
      expect(checkRecurrenceDraft({ everyText, endDate: "" }, next)).toEqual({ every: null, problems: { every: "INVALID_RECURRENCE" }, valid: false });
    }
    for (const endDate of ["2027-01-06", "2027-02-30", "nunca"]) {
      expect(checkRecurrenceDraft({ everyText: "1", endDate }, next)).toEqual({ every: 1, problems: { endDate: "INVALID_END_DATE" }, valid: false });
    }
  });

  it("RF-GAS-52: la entrada lleva el contenido, la regla, la fecha de fin y la versión abierta, nunca la próxima fecha; vaciar la fecha de fin la quita", () => {
    const { fields } = recreateDraft(series(), context);
    const input = recurringUpdateInput(fields, { amountCents: 95_000, split: null, unit: "WEEK", every: 2, endDate: "2027-06-30", expectedUpdatedAt: series().updatedAt });
    expect(input).toEqual({
      description: "Alquiler",
      amountCents: 95_000,
      categoryId: "home",
      paidByMemberId: "a",
      notes: "Piso de la calle Real",
      tagIds: ["t1"],
      unit: "WEEK",
      every: 2,
      endDate: "2027-06-30",
      expectedUpdatedAt: "2026-12-07T10:00:00.000Z",
    });
    expect(recurringUpdateInput(fields, { amountCents: 1, split: null, unit: "WEEK", every: 2, endDate: "", expectedUpdatedAt: "x" }).endDate).toBeNull();
  });
});
