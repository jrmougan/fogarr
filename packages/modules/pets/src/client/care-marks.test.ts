import { describe, expect, it } from "vitest";
import type { Today, TodayItem, UnconfirmedDose } from "../domain/types";
import { applyMarks, itemKey, pendingItems, unconfirmedKey, type CareMark } from "./care-marks";

const NOW = Date.parse("2026-12-22T19:00:00.000Z");
const log = { id: "l1", loggedAt: "2026-12-22T19:10:00.000Z", loggedByMemberId: "m2", notes: null, canUndo: true };
const routine: TodayItem = { id: "routine:t1:2026-12-22:08:00", kind: "ROUTINE", petId: "p1", petName: "Kira", title: "Paseo", detail: null, careKind: "WALK", medicationId: null, careTaskId: "t1", time: "08:00", scheduledAt: "2026-12-22T07:00:00.000Z", assigneeMemberIds: [], status: "LATE", log: null };
const doseItem: TodayItem = { ...routine, id: "dose:d1:2026-12-22T20:00:00Z", kind: "DOSE", title: "Pastilla A", careKind: null, careTaskId: null, medicationId: "d1", time: "21:00", scheduledAt: "2026-12-22T20:00:00Z", status: "PENDING" };
const dose = (scheduledAt: string): UnconfirmedDose => ({ medicationId: "d1", medicationName: "Pastilla A", dose: null, petId: "p1", petName: "Kira", scheduledAt });
const today = (overrides: Partial<Today> = {}): Today => ({ date: "2026-12-22", items: [routine, doseItem], unconfirmedDoses: [dose("2026-12-20T20:00:00.000Z"), dose("2026-12-21T20:00:00.000Z")], ...overrides });
const marked = (overrides: Partial<CareMark> = {}): CareMark => ({ result: { status: "DONE", log }, dose: null, confirmedAt: null, ...overrides });

describe("marcas sobre «Hoy»", () => {
  it("RF-MAS-102 (respuesta optimista): una marca en curso se pinta encima y, al quitarla, la fila es la de antes", () => {
    const view = applyMarks(today(), { [itemKey(routine)]: marked() }, NOW);
    expect(view.items[0]).toMatchObject({ status: "DONE", log: { id: "l1" } });
    expect(pendingItems(view)).toEqual([doseItem]);
    expect(applyMarks(today(), {}, NOW).items).toEqual([routine, doseItem]);
  });

  it("RF-MAS-102 (d, sondeo): una marca confirmada manda hasta la siguiente lectura; después, el servidor", () => {
    const marks = { [itemKey(routine)]: marked({ confirmedAt: NOW }) };
    expect(applyMarks(today(), marks, NOW - 1).items[0]?.status).toBe("DONE");
    expect(applyMarks(today(), marks, NOW).items[0]?.status).toBe("LATE");
  });

  it("RF-MAS-102 (b): desmarcar la devuelve a lo que diga su hora, y un cuidado suelto desaparece", () => {
    const done = { ...routine, status: "DONE", log };
    const later = { ...done, id: "routine:t1:2026-12-22:23:00", time: "23:00", scheduledAt: "2026-12-22T22:00:00.000Z" };
    const extra = { ...done, id: "extra:x1", kind: "EXTRA", careTaskId: null, scheduledAt: null };
    const undo = marked({ result: null });
    const view = applyMarks(today({ items: [done, later, extra] }), { [itemKey(done)]: undo, [itemKey(later)]: undo, "extra:x1": undo }, NOW);
    expect(view.items.map(({ status }) => status)).toEqual(["LATE", "PENDING"]);
  });

  it("RF-MAS-46 (c): marcar una sin confirmar no toca las demás, y sigue a la vista para deshacerla", () => {
    const [first, second] = today().unconfirmedDoses as [UnconfirmedDose, UnconfirmedDose];
    const marks = { [unconfirmedKey(first)]: marked({ result: { status: "GIVEN", log }, dose: first, confirmedAt: NOW }) };
    const view = applyMarks(today(), marks, NOW - 1);
    expect(view.unconfirmed).toEqual([second]);
    expect(view.settled.map(({ dose: { scheduledAt }, status }) => [scheduledAt, status])).toEqual([[first.scheduledAt, "GIVEN"]]);
    // El servidor ya no la trae: sigue en la lista de las marcadas en esta sesión.
    expect(applyMarks(today({ unconfirmedDoses: [second] }), marks, NOW + 1).settled).toHaveLength(1);
    // Alguien la deshace desde otro sitio: vuelve a estar sin confirmar.
    expect(applyMarks(today(), marks, NOW + 1)).toMatchObject({ unconfirmed: [first, second], settled: [] });
  });

  it("RF-MAS-46 (h): al deshacerla vuelve a su sitio, por orden de hora", () => {
    const [first, second] = today().unconfirmedDoses as [UnconfirmedDose, UnconfirmedDose];
    const view = applyMarks(today({ unconfirmedDoses: [second] }), { [unconfirmedKey(first)]: marked({ result: null, dose: first }) }, NOW);
    expect(view.unconfirmed).toEqual([first, second]);
  });

  it("RF-MAS-46 (b): una toma de hoy sin confirmar no sale dos veces", () => {
    const own = dose("2026-12-22T20:00:00.000Z");
    const view = applyMarks(today({ unconfirmedDoses: [own] }), {}, NOW);
    expect(view.items).toEqual([routine]);
    // Y marcada, cuando el servidor la da ya entre las de hoy, tampoco.
    const done = { ...doseItem, status: "DONE", log };
    const after = applyMarks(today({ items: [done], unconfirmedDoses: [] }), { [unconfirmedKey(own)]: marked({ dose: own, confirmedAt: NOW }) }, NOW);
    expect(after).toMatchObject({ items: [done], unconfirmed: [], settled: [] });
  });
});
