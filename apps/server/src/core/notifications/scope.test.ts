import { describe, expect, it } from "vitest";
import { reminderNoticeKey, reminderUnconfirmedKey, type ReminderDue } from "@fogarr/core/kernel";
import { registry } from "@/modules/registry";
import { mayNameInMail } from "./email/privacy";
import { isReminderNoticeCurrent, reminderIdOf, reminderNoticePrefix } from "./email/reminders";
import { admits, scopeOf, type PreferenceRow } from "./scope";

const off = (scope: string, channel: "PUSH" | "EMAIL"): PreferenceRow => ({ scope, channel, enabled: false });
const on = (scope: string, channel: "PUSH" | "EMAIL"): PreferenceRow => ({ scope, channel, enabled: true });

describe("preferencias de avisos", () => {
  it("RF-NUC-94: el ámbito sale del tipo del aviso; el recordatorio de un módulo es un recordatorio", () => {
    expect(scopeOf("core.account.twoFactorFailures")).toBe("account");
    expect(scopeOf("core.reminder.due")).toBe("reminders");
    expect(scopeOf("core.rotation.empty")).toBe("reminders");
    expect(scopeOf("vehicles.reminder.needsDetails")).toBe("vehicles");
    expect(scopeOf("expenses.settlement.requested")).toBe("expenses");
    expect(scopeOf("expenses.expense.created")).toBe("expenses.expense.created");
    expect(scopeOf("core.member.joined")).toBe("household");
    expect(scopeOf("core.export.ready")).toBe("household");
  });

  it("RF-NUC-94: sin elegir nada, push en todo y correo solo en recordatorios; silenciar gana a la fila, salvo en la seguridad de la cuenta", () => {
    for (const type of ["core.reminder.due", "lists.list.shared", "core.member.joined"]) expect(admits([], type, "PUSH"), type).toBe(true);
    expect(admits([], "core.reminder.due", "EMAIL")).toBe(true);
    expect(admits([], "lists.list.shared", "EMAIL")).toBe(false);
    expect(admits([on("lists", "EMAIL")], "lists.list.shared", "EMAIL")).toBe(true);
    expect(admits([on("lists", "EMAIL")], "expenses.settlement.requested", "EMAIL")).toBe(false);
    expect(admits([off("lists", "PUSH")], "lists.list.shared", "PUSH")).toBe(false);
    expect(admits([off("*", "PUSH"), on("lists", "PUSH")], "lists.list.shared", "PUSH")).toBe(false);
    expect(admits([off("*", "PUSH")], "core.member.joined", "PUSH")).toBe(false);
    expect(admits([], "core.member.joined", "EMAIL")).toBe(false);
    // RF-NUC-178: el chat, como el push; un hogar silenciado antes de que existiera sigue en silencio.
    for (const type of ["core.reminder.due", "lists.list.shared", "core.member.joined"]) expect(admits([], type, "CHAT"), type).toBe(true);
    expect(admits([off("*", "PUSH"), off("*", "EMAIL")], "lists.list.shared", "CHAT")).toBe(false);
    const everything = [off("*", "PUSH"), off("*", "EMAIL"), off("account", "PUSH")];
    expect([admits(everything, "core.account.adminPasswordLink", "PUSH"), admits(everything, "core.account.adminPasswordLink", "EMAIL")]).toEqual([true, true]);
  });
});

describe("tipos de aviso con fila propia", () => {
  it("RF-NUC-94: sin tocarla hereda la de su módulo; elegida, manda ella, y silenciar el hogar gana a las dos", () => {
    const type = "expenses.expense.created";
    expect([admits([], type, "PUSH"), admits([], type, "CHAT"), admits([], type, "EMAIL")]).toEqual([true, true, false]);
    expect(admits([off("expenses", "PUSH")], type, "PUSH")).toBe(false);
    expect(admits([on("expenses", "EMAIL")], type, "EMAIL")).toBe(true);
    expect(admits([off("expenses", "PUSH"), on(type, "PUSH")], type, "PUSH")).toBe(true);
    expect(admits([off(type, "PUSH")], type, "PUSH")).toBe(false);
    expect(admits([off(type, "PUSH")], "expenses.settlement.requested", "PUSH")).toBe(true);
    expect(admits([off("*", "PUSH"), on(type, "PUSH")], type, "PUSH")).toBe(false);
  });
});

describe("correo de los avisos", () => {
  it("RF-NUC-92: solo se nombra lo que ve cualquiera del hogar; salud, contratos, pólizas de mascota, documentos y lo desconocido, no", () => {
    const named = (refModule: string | null, refType: string | null) => mayNameInMail(registry.descriptors, { refModule, refType });
    expect(["core:reminder", "lists:list", "vehicles:vehicle", "maintenance:task", "pets:supply", "expenses:settlement"].filter((key) => !named(...(key.split(":") as [string, string])))).toEqual([]);
    expect(
      ["core:document", "core:contact", "pets:medication", "pets:vaccination", "pets:carePlan", "pets:insurancePolicy", "maintenance:contract", "maintenance:contractBill", "lists:inventado", "otro:cosa"].filter((key) =>
        named(...(key.split(":") as [string, string])),
      ),
    ).toEqual([]);
    expect(named(null, null)).toBe(false);
  });

  it("RF-NUC-92: el prefijo de una ocurrencia es el de todas las claves de sus avisos", () => {
    for (const due of [{ dueDate: "2027-05-20", dueAt: null }, { dueDate: null, dueAt: new Date("2027-05-20T10:00:00Z") }] satisfies ReminderDue[]) {
      const prefix = reminderNoticePrefix("rec1", due);
      for (const reason of ["DUE", "FOLLOW_UP", "SNOOZE", "OVERDUE"] as const) expect(reminderNoticeKey("rec1", due, { at: new Date(0), reason, leadMinutes: 0 }).startsWith(prefix)).toBe(true);
      expect(reminderUnconfirmedKey("rec1", due).startsWith(prefix)).toBe(true);
      expect(reminderIdOf(prefix)).toBe("rec1");
    }
    expect(reminderIdOf("expenses.settlement:x")).toBeNull();
  });

  it("RF-NUC-92: un aviso de recordatorio deja de valer si se cierra, se mueve o se pospone después", () => {
    const createdAt = new Date("2027-05-23T07:00:00Z");
    const notice = { type: "core.reminder.due", dedupeKey: "reminder:rec1:2027-05-20:-4320", createdAt };
    const reminder = { id: "rec1", status: "PENDING", dueDate: "2027-05-20", dueAt: null, snoozedUntil: null };
    expect(isReminderNoticeCurrent(notice, reminder)).toBe(true);
    expect(isReminderNoticeCurrent(notice, { ...reminder, snoozedUntil: new Date(createdAt.getTime() - 1) })).toBe(true);
    expect(isReminderNoticeCurrent(notice, { ...reminder, snoozedUntil: new Date(createdAt.getTime() + 1) })).toBe(false);
    expect(isReminderNoticeCurrent(notice, { ...reminder, status: "DONE" })).toBe(false);
    expect(isReminderNoticeCurrent(notice, { ...reminder, dueDate: "2027-06-20" })).toBe(false);
    expect(isReminderNoticeCurrent(notice, undefined)).toBe(false);
  });
});
