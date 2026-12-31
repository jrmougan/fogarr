import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { deliverPendingPush, getNotificationPreferences, setNotificationPreferences } from "@/core/notifications";
import { integrationDatabaseAvailable } from "@/core/testing/integration";
import { startNoticeMailHarness, type Home, type NoticeMailHarness, type Person, type Reply } from "./notice-mail.harness";

// Preferencias de avisos (RF-NUC-94) por HTTP y contra PostgreSQL real; el servicio push es falso.

const PREFERENCES = "/api/v1/me/notification-preferences";

describe.skipIf(!integrationDatabaseAvailable())("preferencias de avisos (PostgreSQL)", () => {
  let h: NoticeMailHarness;
  let ana: Person;
  let berta: Person;
  let casa: Home;
  let playa: Home;

  beforeAll(async () => {
    h = await startNoticeMailHarness("fogarr_preferences");
  });
  afterAll(async () => {
    await h?.stop();
  });
  beforeEach(async () => {
    await h.reset();
    [ana, berta] = [await h.person("Ana"), await h.person("Berta")];
    casa = await h.home("Casa", ana, [[berta, "MEMBER"]]);
    playa = await h.home("Playa", ana, [[berta, "MEMBER"]]);
  });

  const householdIn = (reply: Reply, home: Home) => (reply.json.households as { householdId: string }[]).find((item) => item.householdId === home.id) as Reply["json"];
  const pushOf = async (home: Home, who: Person) => (await h.rowsOf(home, who)).map((row) => row.pushStatus);
  const preferenceRows = (who: Person, home: Home) => h.db().selectFrom("core_notification_preference").select(["scope", "channel", "enabled"]).where("userId", "=", who.id).where("householdId", "=", home.id).execute();

  it("RF-NUC-94: sin elegir nada, todo por push y los recordatorios por correo; las filas son los módulos activos y accesibles, con su nombre", async () => {
    await h.phone(berta);
    await h.db().updateTable("core_household_module").set({ enabled: false }).where("householdId", "=", casa.id).where("moduleId", "=", "pets").execute();
    await h.db().insertInto("core_member_module_access").values({ householdId: casa.id, memberId: h.memberOf(casa, berta), moduleId: "vehicles", access: "NONE" }).execute();
    const reply = await berta.send("GET", PREFERENCES);
    expect(reply.status, reply.text).toBe(200);
    expect(reply.json).toMatchObject({ channels: { push: true, email: true, chat: false }, pushDeviceCount: 1 });
    expect(reply.json.households.map((item: { householdId: string }) => item.householdId)).toEqual([casa.id, playa.id]);
    const { rows, muted, name } = householdIn(reply, casa);
    expect([name, muted]).toEqual(["Casa", false]);
    expect(rows[0]).toEqual({ scope: "reminders", name: "Recordatorios", icon: "Bell", push: true, email: true, chat: true });
    expect(rows.slice(1).map((row: { scope: string }) => row.scope).sort()).toEqual(["expenses", "expenses.expense.created", "lists", "maintenance"]);
    expect(rows[rows.findIndex((row: { scope: string }) => row.scope === "expenses") + 1]).toMatchObject({ scope: "expenses.expense.created", name: "Gastos nuevos", icon: "Receipt" });
    expect(rows.find((row: { scope: string }) => row.scope === "lists")).toMatchObject({ name: "Listas", push: true, email: false });
  });

  it("RF-NUC-28, RF-NUC-94: un hogar a la espera de borrarse no sale en la matriz ni admite cambios, y conserva lo elegido por si se recupera", async () => {
    expect((await h.prefer(berta, casa.id, { muted: true })).status).toBe(200);
    const close = (removalDueAt: Date | null) => h.db().updateTable("core_household").set({ removalRequestedAt: removalDueAt && new Date(), removalDueAt }).where("id", "=", casa.id).execute();
    await close(new Date(Date.now() + 86_400_000));
    const closed = await berta.send("GET", PREFERENCES);
    expect(closed.json.households.map((item: { householdId: string }) => item.householdId)).toEqual([playa.id]);
    expect((await h.prefer(berta, casa.id, { muted: false })).status).toBe(404);
    await close(null);
    expect(householdIn(await berta.send("GET", PREFERENCES), casa)).toMatchObject({ muted: true });
  });

  it("RF-NUC-94: cambia solo lo que se indica, silenciar conserva la matriz y repetirlo no duplica", async () => {
    const changed = await h.prefer(berta, casa.id, { rows: [{ scope: "lists", email: true }, { scope: "reminders", push: false }] });
    expect(changed.status, changed.text).toBe(200);
    const rowsBefore = changed.json.rows;
    expect(rowsBefore.find((row: { scope: string }) => row.scope === "lists")).toMatchObject({ push: true, email: true });
    expect(rowsBefore.find((row: { scope: string }) => row.scope === "reminders")).toMatchObject({ push: false, email: true });
    for (let time = 0; time < 2; time += 1) expect((await h.prefer(berta, casa.id, { muted: true })).json).toMatchObject({ muted: true, rows: rowsBefore });
    expect(await preferenceRows(berta, casa)).toHaveLength(5);
    expect((await h.prefer(berta, casa.id, { muted: false })).json).toMatchObject({ muted: false, rows: rowsBefore });
    expect(householdIn(await berta.send("GET", PREFERENCES), casa).rows).toEqual(rowsBefore);
    // Ni el otro hogar ni la otra persona notan nada.
    expect(await preferenceRows(berta, playa)).toEqual([]);
    expect(await preferenceRows(ana, casa)).toEqual([]);
  });

  it("RF-NUC-94, RF-NUC-91: silenciar un hogar calla su push y no el de otro ni la bandeja; por módulo, solo ese; quien no toca nada recibe lo mismo", async () => {
    const [bertaPhone, anaPhone] = [await h.phone(berta), await h.phone(ana)];
    expect((await h.prefer(berta, casa.id, { muted: true })).status).toBe(200);
    expect((await h.prefer(berta, playa.id, { rows: [{ scope: "lists", push: false }] })).status).toBe(200);
    await h.notice(ana, casa, [berta]);
    await h.notice(berta, casa, [ana]);
    await h.notice(ana, casa, [berta], { type: "core.member.joined", ref: { moduleId: "core", entityType: "member", entityId: "x" } });
    await h.notice(ana, playa, [berta]);
    await h.notice(ana, playa, [berta], { type: "maintenance.task.assigned", ref: { moduleId: "maintenance", entityType: "task", entityId: "t1" } });
    expect(await pushOf(casa, berta)).toEqual(["SKIPPED", "SKIPPED"]);
    expect(await pushOf(casa, ana)).toEqual(["PENDING"]);
    expect((await pushOf(playa, berta)).sort()).toEqual(["PENDING", "SKIPPED"]);
    await deliverPendingPush({ now: new Date() });
    expect(h.pushes().sort()).toEqual([anaPhone, bertaPhone].sort());
    expect((await berta.send("GET", `/api/v1/households/${casa.id}/notifications`)).json.items).toHaveLength(2);
  });

  it("RF-NUC-94: lo que se silencia con un push ya pendiente tampoco sale", async () => {
    await h.phone(berta);
    await h.notice(ana, casa, [berta]);
    expect(await pushOf(casa, berta)).toEqual(["PENDING"]);
    await h.prefer(berta, casa.id, { rows: [{ scope: "lists", push: false }] });
    expect(await deliverPendingPush({ now: new Date() })).toMatchObject({ sent: 0, skipped: 1 });
    expect(h.pushes()).toEqual([]);
    expect(await pushOf(casa, berta)).toEqual(["SKIPPED"]);
  });

  it("RF-NUC-94: la seguridad de la cuenta no se puede silenciar", async () => {
    const token = await h.phone(berta);
    await h.prefer(berta, casa.id, { muted: true });
    await h.notice(ana, casa, [berta], { type: "core.account.adminPasswordLink", ref: { moduleId: "core", entityType: "account", entityId: "security" } });
    const [row] = await h.rowsOf(casa, berta);
    expect(row).toMatchObject({ pushStatus: "PENDING", emailStatus: "PENDING", emailNextAttemptAt: null });
    await deliverPendingPush({ now: new Date() });
    expect(h.pushes()).toEqual([token]);
  });

  it("RF-NUC-94: un hogar ajeno es 404, un módulo inactivo o un ámbito inventado se rechazan, y en un hogar archivado se puede", async () => {
    const extraña = await h.person("Eva");
    expect((await h.prefer(extraña, casa.id, { muted: true })).status).toBe(404);
    expect((await h.prefer(berta, createId(), { muted: true })).status).toBe(404);
    await h.db().updateTable("core_household_module").set({ enabled: false }).where("householdId", "=", casa.id).where("moduleId", "=", "pets").execute();
    const inactive = await h.prefer(berta, casa.id, { muted: true, rows: [{ scope: "pets", push: false }] });
    expect(inactive.status, inactive.text).toBe(422);
    expect((await h.prefer(berta, casa.id, { rows: [{ scope: "*", push: false }] })).status).toBe(400);
    await h.db().updateTable("core_household_module").set({ enabled: false }).where("householdId", "=", casa.id).where("moduleId", "=", "expenses").execute();
    expect((await h.prefer(berta, casa.id, { rows: [{ scope: "expenses.expense.created", push: false }] })).status).toBe(422);
    expect(await preferenceRows(berta, casa)).toEqual([]);
    expect((await ana.send("POST", `/api/v1/households/${casa.id}/status`, { status: "ARCHIVED" })).status).toBe(200);
    expect((await h.prefer(berta, casa.id, { muted: true })).status).toBe(200);
  });

  it("RF-NUC-94, RF-NUC-142: una clave de API las lee, no las cambia, y limitada a un hogar solo ve ese; un dispositivo sí las cambia", async () => {
    const key = await berta.send("POST", "/api/v1/me/api-keys", { name: "Script", expiresInDays: 30 });
    expect(key.status, key.text).toBe(201);
    const token = String(key.json.key ?? key.json.token);
    expect((await berta.send("GET", PREFERENCES, undefined, token)).json.households).toHaveLength(2);
    expect((await berta.send("PUT", PREFERENCES, { householdId: casa.id, muted: true }, token)).status).toBe(403);

    const options = { translate: (text: string) => text };
    const limited = await getNotificationPreferences({ kind: "api", userId: berta.id, deviceId: null, apiKey: { id: "k", householdId: playa.id } } as never, options);
    expect(limited.households.map((item) => item.householdId)).toEqual([playa.id]);
    const device = { kind: "user", userId: berta.id, deviceId: "movil" } as const;
    expect((await setNotificationPreferences(device, await h.contextOf(berta, casa.id), { householdId: casa.id, muted: true }, options)).muted).toBe(true);
  });

  it("RF-NUC-39, RF-NUC-94: al salir de un hogar se borran las preferencias de ese hogar y de esa persona, y nada más", async () => {
    for (const who of [ana, berta]) await h.prefer(who, casa.id, { muted: true });
    await h.prefer(berta, playa.id, { muted: true });
    const left = await ana.send("DELETE", `/api/v1/households/${casa.id}/members/${h.memberOf(casa, berta)}`);
    expect(left.status, left.text).toBe(200);
    expect(await preferenceRows(berta, casa)).toEqual([]);
    expect(await preferenceRows(berta, playa)).toHaveLength(3);
    expect(await preferenceRows(ana, casa)).toHaveLength(3);
    expect((await berta.send("GET", PREFERENCES)).json.households).toHaveLength(1);
  });
});
