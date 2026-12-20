import { describe, expect, it } from "vitest";
import { formatReminderDue, groupReminders, turnOf, upcomingRows } from "./reminder-view";

const item = (dueOn: string, overdue = false) => ({ dueOn, overdue });

describe("RF-NUC-85 (web): agrupación por vencimiento", () => {
  it("separa vencidos, hoy, próximos 7 días y más adelante, sin grupos vacíos", () => {
    const today = "2026-12-28";
    const groups = groupReminders([item("2026-12-20", true), item("2026-12-28"), item("2026-12-29"), item("2027-01-04"), item("2027-01-05")], today);
    expect(groups.map(({ group, items }) => [group, items.map((entry) => entry.dueOn)])).toEqual([
      ["overdue", ["2026-12-20"]],
      ["today", ["2026-12-28"]],
      ["week", ["2026-12-29", "2027-01-04"]],
      ["later", ["2027-01-05"]],
    ]);
    expect(groupReminders([item("2027-03-01")], today).map(({ group }) => group)).toEqual(["later"]);
  });

  it("uno de hoy con la hora pasada está vencido, y una respuesta de ayer no lo deja en «Hoy»", () => {
    expect(groupReminders([item("2026-12-28", true), item("2026-12-27")], "2026-12-28")).toEqual([{ group: "overdue", items: [item("2026-12-28", true), item("2026-12-27")] }]);
  });

  it("la hora se enseña en la zona del hogar", () => {
    const due = { dueAt: "2026-12-28T17:30:00.000Z", dueOn: "2026-12-29" };
    expect(formatReminderDue(due, "es", "Pacific/Auckland")).toMatch(/29 dic 2026.*6:30/);
    expect(formatReminderDue(due, "es", "Europe/Madrid")).toMatch(/28 dic 2026.*18:30/);
  });
});

describe("RF-NUC-168 (web): turno de una fila", () => {
  const rotation = { id: "rot", mode: "OCCURRENCE", memberIds: ["m1", "m2"], anchorDate: null, currentMemberId: "m1", nextMemberId: "m2" };

  it("a quién le toca es su asignado y, si está pendiente, quién va después", () => {
    expect(turnOf({ rotation, assigneeMemberIds: ["m1"], status: "PENDING" })).toEqual({ current: "m1", next: "m2" });
    // Cerrada o sin confirmar, el «después» ya no es de esta ocurrencia.
    expect(turnOf({ rotation, assigneeMemberIds: ["m1"], status: "UNCONFIRMED" })).toEqual({ current: "m1", next: null });
    // Un turno de una sola persona no dice «después, ella misma».
    expect(turnOf({ rotation: { ...rotation, nextMemberId: "m1" }, assigneeMemberIds: ["m1"], status: "PENDING" })).toEqual({ current: "m1", next: null });
    expect(turnOf({ rotation, assigneeMemberIds: [], status: "PENDING" })).toEqual({ current: null, next: "m2" });
    expect(turnOf({ rotation: null, assigneeMemberIds: ["m1"], status: "PENDING" })).toBeNull();
    expect(turnOf({ assigneeMemberIds: ["m1"], status: "PENDING" })).toBeNull();
  });
});

describe("RF-NUC-169 (k) (web): «Próximamente» con las sin confirmar primero", () => {
  it("pone primero las sin confirmar y rellena con los pendientes hasta el máximo", () => {
    expect(upcomingRows(["u1", "u2"], ["p1", "p2", "p3", "p4"], 5)).toEqual({ unconfirmed: ["u1", "u2"], pending: ["p1", "p2", "p3"] });
    expect(upcomingRows(["u1", "u2", "u3", "u4", "u5", "u6"], ["p1"], 5)).toEqual({ unconfirmed: ["u1", "u2", "u3", "u4", "u5"], pending: [] });
    expect(upcomingRows([], ["p1"], 5)).toEqual({ unconfirmed: [], pending: ["p1"] });
  });
});
