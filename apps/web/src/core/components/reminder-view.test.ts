import { describe, expect, it } from "vitest";
import { formatReminderDue, groupReminders } from "./reminder-view";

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
