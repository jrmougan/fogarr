import { describe, expect, it } from "vitest";
import { zonedInstant } from "../lib/dates";
import {
  areValidLeadTimes,
  isReminderOverdue,
  nextReminderOccurrence,
  pendingReminderNotice,
  reminderAnchorOf,
  reminderNoticeKey,
  reminderNotices,
  type ReminderDue,
  type ReminderRecurrence,
} from "./reminder-policy";

const MADRID = "Europe/Madrid";
const day = (dueDate: string): ReminderDue => ({ dueDate, dueAt: null });
const at = (date: string, time: string, zone = MADRID): ReminderDue => ({ dueDate: null, dueAt: zonedInstant(date, time, zone) });
const NOW = new Date("2026-12-20T12:00:00.000Z");

function next(recurrence: ReminderRecurrence, due: ReminderDue, kind: "complete" | "skip", on: string, options: { now?: Date; anchor?: ReminderDue } = {}) {
  const series = { recurrence, ...reminderAnchorOf(options.anchor ?? due, MADRID) };
  const result = nextReminderOccurrence(series, due, { kind, on }, { timeZone: MADRID, now: options.now ?? NOW });
  return result && (result.due.dueDate ?? result.due.dueAt?.toISOString());
}

describe("RF-NUC-83: siguiente ocurrencia", () => {
  it("DUE cuenta desde la fecha prevista y COMPLETION desde la de realización", () => {
    expect(next({ unit: "MONTH", every: 6, anchor: "DUE" }, day("2026-12-01"), "complete", "2026-12-20")).toBe("2027-06-01");
    expect(next({ unit: "MONTH", every: 6, anchor: "COMPLETION" }, day("2026-12-01"), "complete", "2026-12-18")).toBe("2027-06-18");
  });

  it("DUE: adelantarse no repite la ocurrencia y atrasarse dos ciclos no deja dos seguidas", () => {
    expect(next({ unit: "MONTH", every: 1, anchor: "DUE" }, day("2027-01-01"), "complete", "2026-12-20")).toBe("2027-02-01");
    expect(next({ unit: "MONTH", every: 1, anchor: "DUE" }, day("2026-10-05"), "complete", "2026-12-20")).toBe("2027-01-05");
  });

  it("DUE: una serie del día 31 recorta en los meses cortos y vuelve al 31", () => {
    const rule: ReminderRecurrence = { unit: "MONTH", every: 1, anchor: "DUE" };
    expect(next(rule, day("2027-01-31"), "complete", "2027-01-31")).toBe("2027-02-28");
    expect(next(rule, day("2027-02-28"), "complete", "2027-02-28", { anchor: day("2027-01-31") })).toBe("2027-03-31");
    expect(next({ unit: "YEAR", every: 1, anchor: "DUE" }, day("2027-02-28"), "complete", "2027-02-28", { anchor: day("2024-02-29") })).toBe("2028-02-29");
  });

  it("omitir pasa a la siguiente que aún vale: la de hoy incluida", () => {
    expect(next({ unit: "DAY", every: 1, anchor: "DUE" }, day("2026-12-15"), "skip", "2026-12-20")).toBe("2026-12-20");
    expect(next({ unit: "WEEK", every: 1, anchor: "DUE" }, day("2026-12-20"), "skip", "2026-12-20")).toBe("2026-12-27");
    expect(next({ unit: "MONTH", every: 3, anchor: "COMPLETION" }, day("2026-10-01"), "skip", "2026-12-20")).toBe("2027-03-20");
    expect(next({ unit: "MONTH", every: 3, anchor: "COMPLETION" }, day("2027-01-10"), "skip", "2026-12-20")).toBe("2027-04-10");
  });

  it("`until` es la última fecha posible, incluida; después la serie termina", () => {
    expect(next({ unit: "DAY", every: 1, anchor: "DUE", until: "2026-12-21" }, day("2026-12-20"), "complete", "2026-12-20")).toBe("2026-12-21");
    expect(next({ unit: "DAY", every: 1, anchor: "DUE", until: "2026-12-20" }, day("2026-12-20"), "complete", "2026-12-20")).toBeNull();
  });

  it("con hora, completar pasada la medianoche no se salta la ocurrencia de ese día", () => {
    const rule: ReminderRecurrence = { unit: "DAY", every: 1, anchor: "DUE" };
    const now = zonedInstant("2026-12-21", "00:30", MADRID);
    expect(next(rule, at("2026-12-20", "23:00"), "complete", "2026-12-21", { now })).toBe(zonedInstant("2026-12-21", "23:00", MADRID).toISOString());
  });

  it("con hora, el siguiente nunca nace vencido: ni al omitir tarde ni al completar otro día", () => {
    const rule: ReminderRecurrence = { unit: "DAY", every: 1, anchor: "DUE" };
    const now = zonedInstant("2026-12-20", "17:00", MADRID);
    const nine = (date: string) => zonedInstant(date, "09:00", MADRID).toISOString();
    expect(next(rule, at("2026-12-18", "09:00"), "skip", "2026-12-20", { now })).toBe(nine("2026-12-21"));
    expect(next(rule, at("2026-12-18", "20:00"), "skip", "2026-12-20", { now })).toBe(zonedInstant("2026-12-20", "20:00", MADRID).toISOString());
    expect(next(rule, at("2026-12-15", "09:00"), "complete", "2026-12-19", { now })).toBe(nine("2026-12-20"));
  });

  it("la serie termina en la última fecha admitida y una muy atrasada salta a la siguiente vigente", () => {
    expect(next({ unit: "DAY", every: 1, anchor: "DUE" }, day("2199-12-31"), "complete", "2026-12-20")).toBeNull();
    expect(next({ unit: "DAY", every: 1, anchor: "DUE" }, at("1900-01-02", "09:00"), "complete", "2026-12-20", { now: NOW })).toBe("2026-12-21T08:00:00.000Z");
  });

  it("cambio de hora: la cita de las 10:00 sigue siendo a las 10:00, y la de las 02:30 vuelve a su hora tras el día en que no existe", () => {
    const rule: ReminderRecurrence = { unit: "DAY", every: 1, anchor: "DUE" };
    const before = zonedInstant("2027-03-27", "12:00", MADRID);
    expect(next(rule, at("2027-03-27", "10:00"), "complete", "2027-03-27", { now: before })).toBe("2027-03-28T08:00:00.000Z");
    const gap = next(rule, at("2027-03-27", "02:30"), "complete", "2027-03-27", { now: before });
    expect(gap).toBe("2027-03-28T01:30:00.000Z");
    const gapDue: ReminderDue = { dueDate: null, dueAt: new Date(gap as string) };
    expect(next(rule, gapDue, "complete", "2027-03-28", { now: zonedInstant("2027-03-28", "12:00", MADRID), anchor: at("2027-03-27", "02:30") })).toBe("2027-03-29T00:30:00.000Z");
  });
});

describe("RF-NUC-81: avisos", () => {
  const instants = (due: ReminderDue, leadTimes: number[], snoozedUntil: Date | null = null, zone = MADRID) =>
    reminderNotices({ due, leadTimes, snoozedUntil }, zone).map((notice) => [notice.at.toISOString(), notice.reason, notice.leadMinutes]);

  it("día completo: 7 días antes, 1 día antes, el propio día y un único «sigue pendiente», a las 09:00 de la zona del hogar", () => {
    expect(instants(day("2027-01-15"), [10080, 1440])).toEqual([
      ["2027-01-08T08:00:00.000Z", "LEAD", 10080],
      ["2027-01-14T08:00:00.000Z", "LEAD", 1440],
      ["2027-01-15T08:00:00.000Z", "DUE", 0],
      ["2027-01-18T08:00:00.000Z", "FOLLOW_UP", -4320],
    ]);
    expect(instants(day("2027-01-15"), [], null, "America/New_York")[0]).toEqual(["2027-01-15T14:00:00.000Z", "DUE", 0]);
  });

  it("cambio de hora entre la antelación y el vencimiento: siempre a las 09:00 locales", () => {
    expect(instants(day("2027-03-30"), [10080, 1440]).map(([instant]) => instant)).toEqual([
      "2027-03-23T08:00:00.000Z",
      "2027-03-29T07:00:00.000Z",
      "2027-03-30T07:00:00.000Z",
      "2027-04-02T07:00:00.000Z",
    ]);
  });

  it("con hora: a su hora, y las antelaciones sueltas en minutos exactos", () => {
    expect(instants(at("2027-03-28", "10:00"), [1440, 30]).map(([instant]) => instant)).toEqual([
      "2027-03-27T09:00:00.000Z",
      "2027-03-28T07:30:00.000Z",
      "2027-03-28T08:00:00.000Z",
      "2027-03-31T08:00:00.000Z",
    ]);
  });

  it("RF-NUC-83: aplazado, ninguno hasta entonces y ese día solo uno; los posteriores siguen", () => {
    expect(instants(day("2027-01-15"), [10080, 1440], zonedInstant("2027-01-14", "09:00", MADRID)).map(([instant, reason]) => [instant, reason])).toEqual([
      ["2027-01-14T08:00:00.000Z", "SNOOZE"],
      ["2027-01-15T08:00:00.000Z", "DUE"],
      ["2027-01-18T08:00:00.000Z", "FOLLOW_UP"],
    ]);
  });

  it("no envía los atrasados, ni más de uno si se juntan, ni nada con más de un día de retraso", () => {
    const base = { due: day("2027-01-15"), leadTimes: [10080, 1440], snoozedUntil: null };
    const pending = (noticedUntil: string, now: string) => pendingReminderNotice({ ...base, noticedUntil: new Date(noticedUntil) }, MADRID, new Date(now))?.leadMinutes ?? null;
    // Creado tres días antes: la antelación de 7 días ya ha pasado.
    expect(pending("2027-01-12T10:00:00.000Z", "2027-01-12T10:05:00.000Z")).toBeNull();
    expect(pending("2027-01-12T10:00:00.000Z", "2027-01-14T07:59:00.000Z")).toBeNull();
    expect(pending("2027-01-12T10:00:00.000Z", "2027-01-14T08:00:00.000Z")).toBe(1440);
    expect(pending("2027-01-14T08:00:00.000Z", "2027-01-14T08:05:00.000Z")).toBeNull();
    // Servidor parado desde el día anterior: solo el del propio día.
    expect(pending("2027-01-12T10:00:00.000Z", "2027-01-15T08:00:00.000Z")).toBe(0);
    expect(pending("2027-01-12T10:00:00.000Z", "2027-01-17T08:00:00.000Z")).toBeNull();
  });

  it("RF-NUC-87: la clave depende de recordatorio, vencimiento y antelación, no de cuándo se calculó", () => {
    const [first] = reminderNotices({ due: day("2027-01-15"), leadTimes: [10080], snoozedUntil: null }, MADRID);
    expect(first && reminderNoticeKey("r1", day("2027-01-15"), first)).toBe("reminder:r1:2027-01-15:10080");
  });
});

describe("RF-NUC-85: vencido", () => {
  it("día completo desde el día siguiente en la zona del hogar; con hora, desde ese instante", () => {
    const late = new Date("2026-12-20T23:30:00.000Z"); // ya es día 21 en Madrid
    expect(isReminderOverdue(day("2026-12-20"), MADRID, late)).toBe(true);
    expect(isReminderOverdue(day("2026-12-20"), "UTC", late)).toBe(false);
    expect(isReminderOverdue(at("2026-12-20", "10:00"), MADRID, NOW)).toBe(true);
  });
});

describe("antelaciones", () => {
  it("cinco como mucho, y días enteros en los de día completo", () => {
    expect(areValidLeadTimes([10080, 1440], true)).toBe(true);
    expect(areValidLeadTimes([30], true)).toBe(false);
    expect(areValidLeadTimes([30], false)).toBe(true);
    expect(areValidLeadTimes([1, 2, 3, 4, 5, 6], false)).toBe(false);
    expect(areValidLeadTimes([-1440], true)).toBe(false);
  });
});
