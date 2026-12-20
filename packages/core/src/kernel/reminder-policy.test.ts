import { describe, expect, it } from "vitest";
import { zonedInstant } from "../lib/dates";
import {
  areValidLeadTimes,
  areValidWeekdays,
  isReminderOverdue,
  nextReminderOccurrence,
  pendingReminderNotice,
  reminderAnchorOf,
  reminderDueStart,
  reminderMissedAt,
  reminderNoticeKey,
  reminderNotices,
  reminderUnconfirmedKey,
  scheduledNextOccurrence,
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

describe("RF-NUC-169: rutinas", () => {
  const scheduled = (recurrence: ReminderRecurrence, due: ReminderDue, anchor: ReminderDue = due) => {
    const result = scheduledNextOccurrence({ recurrence, ...reminderAnchorOf(anchor, MADRID) }, due, MADRID);
    return result && (result.due.dueDate ?? result.due.dueAt?.toISOString());
  };
  const chain = (recurrence: ReminderRecurrence, first: ReminderDue, count: number) => {
    const series = { recurrence, ...reminderAnchorOf(first, MADRID) };
    const out: string[] = [];
    let due: ReminderDue | null = first;
    for (let index = 0; index < count && due; index += 1) {
      const result = scheduledNextOccurrence(series, due, MADRID);
      due = result?.due ?? null;
      if (due) out.push(due.dueDate ?? (due.dueAt as Date).toISOString());
    }
    return out;
  };

  it("RF-NUC-169 (a): días de la semana: vacío, repetido, fuera de 1 a 7 o con otra unidad no valen", () => {
    expect(areValidWeekdays({ unit: "WEEK", weekdays: [1, 3, 5] })).toBe(true);
    expect(areValidWeekdays({ unit: "WEEK", weekdays: null })).toBe(true);
    expect(areValidWeekdays({ unit: "DAY" })).toBe(true);
    expect(areValidWeekdays({ unit: "WEEK", weekdays: [] })).toBe(false);
    expect(areValidWeekdays({ unit: "WEEK", weekdays: [1, 1] })).toBe(false);
    expect(areValidWeekdays({ unit: "WEEK", weekdays: [0] })).toBe(false);
    expect(areValidWeekdays({ unit: "WEEK", weekdays: [8] })).toBe(false);
    expect(areValidWeekdays({ unit: "WEEK", weekdays: [1.5] })).toBe(false);
    expect(areValidWeekdays({ unit: "DAY", weekdays: [1] })).toBe(false);
    expect(areValidWeekdays({ unit: "MONTH", weekdays: [1] })).toBe(false);
  });

  it("RF-NUC-169 (a): lunes, miércoles y viernes: la siguiente cae en el siguiente día marcado", () => {
    const rule: ReminderRecurrence = { unit: "WEEK", every: 1, anchor: "DUE", weekdays: [1, 3, 5] };
    // 1 de marzo de 2027, lunes.
    expect(chain(rule, day("2027-03-01"), 5)).toEqual(["2027-03-03", "2027-03-05", "2027-03-08", "2027-03-10", "2027-03-12"]);
    // Completar el miércoles lleva al viernes; completarlo tarde, el sábado, al lunes.
    expect(next(rule, day("2027-03-03"), "complete", "2027-03-03", { anchor: day("2027-03-01") })).toBe("2027-03-05");
    expect(next(rule, day("2027-03-05"), "complete", "2027-03-06", { anchor: day("2027-03-01") })).toBe("2027-03-08");
  });

  it("RF-NUC-169 (a): cada dos semanas se salta la semana intermedia; cruza el fin de año", () => {
    expect(chain({ unit: "WEEK", every: 2, anchor: "DUE", weekdays: [1, 5] }, day("2027-03-01"), 3)).toEqual(["2027-03-05", "2027-03-15", "2027-03-19"]);
    // 20 de diciembre de 2027, lunes: la siguiente, el lunes 3 de enero de 2028.
    expect(chain({ unit: "WEEK", every: 2, anchor: "DUE", weekdays: [1] }, day("2027-12-20"), 2)).toEqual(["2028-01-03", "2028-01-17"]);
    // Viernes y sábado desde el viernes 31 de diciembre de 2027.
    expect(chain({ unit: "WEEK", every: 1, anchor: "DUE", weekdays: [5, 6] }, day("2027-12-31"), 3)).toEqual(["2028-01-01", "2028-01-07", "2028-01-08"]);
  });

  it("RF-NUC-169 (b): una rutina diaria a las 08:00 sigue a las 08:00 de pared al cruzar el último domingo de marzo y el de octubre", () => {
    const daily: ReminderRecurrence = { unit: "DAY", every: 1, anchor: "DUE" };
    expect(chain(daily, at("2027-03-27", "08:00"), 2)).toEqual(["2027-03-28T06:00:00.000Z", "2027-03-29T06:00:00.000Z"]);
    expect(chain(daily, at("2027-10-30", "08:00"), 2)).toEqual(["2027-10-31T07:00:00.000Z", "2027-11-01T07:00:00.000Z"]);
    expect(chain({ unit: "WEEK", every: 1, anchor: "DUE", weekdays: [6, 7] }, at("2027-03-27", "08:00"), 1)).toEqual(["2027-03-28T06:00:00.000Z"]);
  });

  it("RF-NUC-169 (c): la siguiente del calendario no depende de cuándo se hizo; con COMPLETION, el vencimiento más el intervalo; `until` termina la serie", () => {
    expect(scheduled({ unit: "DAY", every: 1, anchor: "DUE" }, at("2027-05-20", "20:00"))).toBe("2027-05-21T18:00:00.000Z");
    expect(scheduled({ unit: "DAY", every: 2, anchor: "COMPLETION" }, day("2027-05-20"))).toBe("2027-05-22");
    expect(scheduled({ unit: "DAY", every: 1, anchor: "DUE", until: "2027-05-20" }, day("2027-05-20"))).toBeNull();
    expect(scheduled({ unit: "MONTH", every: 1, anchor: "DUE" }, day("2027-02-28"), day("2027-01-31"))).toBe("2027-03-31");
  });

  it("RF-NUC-169 (c, j): cuándo deja de estar pendiente: SKIP al llegar la siguiente; CONFIRM pasado su margen o al llegar antes la siguiente; KEEP, nunca", () => {
    const due = at("2027-05-20", "08:00"); // 06:00Z
    const nextDue = at("2027-05-20", "16:00"); // 14:00Z
    expect(reminderMissedAt({ due, missedPolicy: "SKIP", overdueNotifyMinutes: null }, nextDue, MADRID)?.toISOString()).toBe("2027-05-20T14:00:00.000Z");
    expect(reminderMissedAt({ due, missedPolicy: "SKIP", overdueNotifyMinutes: null }, null, MADRID)).toBeNull();
    expect(reminderMissedAt({ due, missedPolicy: "CONFIRM", overdueNotifyMinutes: 60 }, nextDue, MADRID)?.toISOString()).toBe("2027-05-20T07:00:00.000Z");
    expect(reminderMissedAt({ due, missedPolicy: "CONFIRM", overdueNotifyMinutes: 600 }, nextDue, MADRID)?.toISOString()).toBe("2027-05-20T14:00:00.000Z");
    expect(reminderMissedAt({ due, missedPolicy: "CONFIRM", overdueNotifyMinutes: 600 }, null, MADRID)?.toISOString()).toBe("2027-05-20T16:00:00.000Z");
    expect(reminderMissedAt({ due, missedPolicy: "KEEP", overdueNotifyMinutes: 60 }, nextDue, MADRID)).toBeNull();
    // Una rutina de día completo: al empezar el día siguiente en la zona del hogar.
    expect(reminderDueStart(day("2027-05-21"), MADRID).toISOString()).toBe("2027-05-20T22:00:00.000Z");
    expect(reminderMissedAt({ due: day("2027-05-20"), missedPolicy: "SKIP", overdueNotifyMinutes: null }, day("2027-05-21"), MADRID)?.toISOString()).toBe("2027-05-20T22:00:00.000Z");
  });

  it("RF-NUC-169 (e, f, l): avisos de rutinas y tomas: aviso propio si sigue sin marcar, sin «sigue pendiente»; siempre el de su hora, también con `leadTimes: []`", () => {
    const due = at("2027-05-20", "08:00");
    const notices = (input: Partial<Parameters<typeof reminderNotices>[0]>) =>
      reminderNotices({ due, leadTimes: [], snoozedUntil: null, ...input }, MADRID).map((notice) => [notice.at.toISOString(), notice.reason, notice.leadMinutes]);
    expect(notices({ missedPolicy: "SKIP" })).toEqual([["2027-05-20T06:00:00.000Z", "DUE", 0]]);
    expect(notices({ missedPolicy: "CONFIRM", overdueNotifyMinutes: 60 })).toEqual([["2027-05-20T06:00:00.000Z", "DUE", 0]]);
    expect(notices({ missedPolicy: "SKIP", overdueNotifyMinutes: 30 })).toEqual([
      ["2027-05-20T06:00:00.000Z", "DUE", 0],
      ["2027-05-20T06:30:00.000Z", "OVERDUE", -30],
    ]);
    expect(notices({ missedPolicy: "SKIP", leadTimes: [0], overdueNotifyMinutes: 30 })).toEqual([
      ["2027-05-20T06:00:00.000Z", "DUE", 0],
      ["2027-05-20T06:30:00.000Z", "OVERDUE", -30],
    ]);
    // La toma: su margen decide cuándo queda sin confirmar; ese aviso lo da el trabajo.
    expect(notices({ missedPolicy: "CONFIRM", leadTimes: [0], overdueNotifyMinutes: 60 })).toEqual([["2027-05-20T06:00:00.000Z", "DUE", 0]]);
    const pending = pendingReminderNotice({ due, leadTimes: [], snoozedUntil: null, missedPolicy: "SKIP", overdueNotifyMinutes: 30, noticedUntil: new Date("2027-05-20T05:00:00.000Z") }, MADRID, new Date("2027-05-20T06:31:00.000Z"));
    expect(pending?.reason).toBe("OVERDUE");
    expect(pending && reminderNoticeKey("r1", due, pending)).toBe("reminder:r1:2027-05-20T06:00:00.000Z:overdue");
    expect(reminderUnconfirmedKey("r1", due)).toBe("reminder:r1:2027-05-20T06:00:00.000Z:unconfirmed");
  });

  it("RF-NUC-169: un recordatorio KEEP avisa exactamente como antes, con o sin la opción escrita", () => {
    for (const due of [day("2027-01-15"), at("2027-03-28", "10:00")]) {
      const base = { due, leadTimes: [10080, 1440, 30].filter((lead) => due.dueAt !== null || lead % 1440 === 0), snoozedUntil: null };
      expect(reminderNotices({ ...base, missedPolicy: "KEEP" }, MADRID)).toEqual(reminderNotices(base, MADRID));
      expect(reminderNotices(base, MADRID).map((notice) => notice.reason)).toContain("FOLLOW_UP");
    }
  });
});
