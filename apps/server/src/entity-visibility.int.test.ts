import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { MAX_ITEMS_PER_LIST } from "@fogarr/module-lists/domain/types";
import { addToPlainDate, todayIn, zonedInstant } from "@fogarr/core/lib/dates";
import type { List, ListItem } from "@fogarr/module-lists/domain/types";
import { configureEntityVisibility } from "@/core/entity-visibility";
import { runExports } from "@/core/export";
import { createTranslatorFactory } from "@/core/i18n";
import { configurePush, createExpoPushProvider, deliverPendingEmail, deliverPendingPush, type FetchLike } from "@/core/notifications";
import { scanReminders } from "@/core/reminders";
import { integrationDatabaseAvailable, integrationDb, seedReplicated } from "@/core/testing/integration";
import { createMcpHarness } from "@/core/testing/mcp";
import { startFakeSmtp, type FakeSmtp } from "@/core/testing/smtp";
import { readZip } from "@/core/testing/zip";
import { runDueRecurrences, setRecurrence } from "@/modules/lists/server/recurrence.service";
import { moduleMessages } from "@/modules/messages";
import { registry } from "@/modules/registry";
import { H, type Person } from "./household.harness";
import { startListsServer, type Home, type ListsServer } from "./lists.harness";

// Lo que cuelga de una entidad que no ve todo el hogar (`@/core/entity-visibility`; RF-NUC-80, 85 y 91):
// el recordatorio de una tarea de una lista privada o compartida con algunas personas, por TODAS las vías por
// las que se podría ver. Ana la crea, Carlos está incluido y Dani (ADMIN), Mario y Eva no.

const TASK = "Recoger el anillo de compromiso";
const LIST = "Pedida de mano en el faro";
const SECRETS = [TASK, LIST, "anillo", "Pedida"];
const DUE = addToPlainDate(todayIn("Europe/Madrid", new Date()), { days: 1 });
/** El día en que vence, pasada la hora del aviso. */
const NOW = zonedInstant(DUE, "09:05", "Europe/Madrid");
/** Tres días vencido: el único aviso que sale también por correo (RF-NUC-92). */
const OVERDUE = zonedInstant(addToPlainDate(DUE, { days: 3 }), "09:05", "Europe/Madrid");
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

const visibility = () => registry.manifests.flatMap(({ descriptor, providers }) => (providers?.visibility ? [{ moduleId: descriptor.id, provider: providers.visibility }] : []));

describe.skipIf(!integrationDatabaseAvailable())("recordatorios y avisos de lo que no ve todo el hogar (PostgreSQL)", () => {
  let s: ListsServer;
  let smtp: FakeSmtp;
  let pushes: Array<{ to: string; title: string; body: string; data: Record<string, string> }> = [];
  const phones = new Map<string, string>();
  const mcp = createMcpHarness(() => s.app);

  beforeAll(async () => {
    smtp = await startFakeSmtp();
    s = await startListsServer("fogarr_entity_vis", { FOGARR_SMTP_URL: `smtp://127.0.0.1:${smtp.port}`, FOGARR_SMTP_TLS: "off", FOGARR_MAIL_FROM: "fogarr <fogarr@fogarr.test>" });
    const fakeFetch: FetchLike = async (_url, init) => {
      const messages = JSON.parse(String(init.body)) as typeof pushes;
      pushes.push(...messages);
      return new Response(JSON.stringify({ data: messages.map(() => ({ status: "ok", id: createId() })) }), { status: 200, headers: { "content-type": "application/json" } });
    };
    // Con el contenido completo: es el caso en el que un aviso de más diría algo.
    configurePush({ mode: "expo", content: "full", provider: createExpoPushProvider({ fetch: fakeFetch }), translator: await createTranslatorFactory(moduleMessages), kickDelaysMs: [] });
    for (const user of [s.ana, s.dani, s.carlos, s.mario, s.eva]) {
      const token = `ExponentPushToken[${createId()}]`;
      phones.set(token, user.name);
      await integrationDb().insertInto("core_device").values({ id: createId(), userId: user.id, name: "Móvil", platform: "ANDROID", appVersion: "1.0.0", apiRevision: 48, accessTokenHash: createId(), accessTokenExpiresAt: new Date(), refreshTokenHash: createId(), pushToken: token, pushProvider: "EXPO", pushTokenUpdatedAt: new Date() }).execute();
    }
  });
  beforeEach(async () => {
    pushes = [];
    smtp.mails.length = 0;
    await s.forgetRateLimits();
    // Nada pendiente de otra prueba: el escaneo y las entregas recorren toda la instancia.
    await integrationDb().updateTable("core_notification").set({ pushStatus: "SKIPPED", emailStatus: "SKIPPED" }).execute();
    await integrationDb().deleteFrom("core_reminder").execute();
  });
  afterEach(() => configureEntityVisibility({ descriptors: registry.descriptors, visibility: visibility() }));
  afterAll(async () => {
    configurePush({});
    await s?.stop();
    await smtp?.close();
  });

  const people = (): Array<[Person, "ana" | "dani" | "carlos" | "mario" | "eva"]> => [[s.ana, "ana"], [s.dani, "dani"], [s.carlos, "carlos"], [s.mario, "mario"], [s.eva, "eva"]];
  const get = async (at: Home, user: Person, path: string) => {
    const reply = await user.send("GET", H(at.id, path));
    expect(reply.status, `${user.name} ${path}`).toBe(200);
    return reply;
  };
  const reminderOf = async (itemId: string) => (await integrationDb().selectFrom("core_reminder").select("id").where("refId", "=", itemId).where("status", "=", "PENDING").executeTakeFirstOrThrow()).id;
  const hasUnread = async (at: Home, user: Person) => ((await user.send("GET", "/api/v1/households")).json["items"] as Array<{ id: string; hasUnreadNotifications: boolean }>).find((each) => each.id === at.id)?.hasUnreadNotifications;
  const pushedTo = (text = "") => pushes.filter((push) => `${push.title} ${push.body}`.includes(text)).map((push) => phones.get(push.to)).sort();
  const mailedTo = () => smtp.mails.flatMap((mail) => mail.to).sort();
  const deliver = async (now = NOW) => {
    await deliverPendingPush({ now });
    await deliverPendingEmail({ now: new Date(now.getTime() + 20 * 60_000) });
  };

  async function scene(at: Home, mode: "PRIVATE" | "RESTRICTED", body: Record<string, unknown> = {}): Promise<{ list: List; task: ListItem; reminderId: string }> {
    const list = await s.newList(at, s.ana, { name: LIST, type: "TODO", visibility: mode, ...(mode === "RESTRICTED" ? { sharedWithMemberIds: [at.carlos] } : {}) });
    const task = await s.addItem(at, s.ana, list.id, { name: TASK, dueDate: DUE, ...body });
    return { list, task, reminderId: await reminderOf(task.id) };
  }

  /** Todo lo que se puede leer de un hogar en lo que podría salir un recordatorio o su aviso. */
  async function everything(at: Home, user: Person): Promise<Record<string, string>> {
    const key = await mcp.createKey(user.id, { householdId: at.id });
    const range = `from=${todayIn("Europe/Madrid", new Date())}&to=${addToPlainDate(DUE, { days: 20 })}`;
    const tool = async (name: string, args: Record<string, unknown> = {}) => JSON.stringify(await mcp.ok(key, name, { householdId: at.id, ...args }));
    const read = async (path: string) => (await get(at, user, path)).text;
    return {
      reminders: await read("/reminders"),
      closed: await read("/reminders?status=CLOSED"),
      byRef: await read("/reminders?refModule=lists"),
      agenda: await read(`/calendar?${range}`),
      upcoming: await read(`/calendar?${range}&includeOverdue=true`),
      search: await read(`/search?q=${encodeURIComponent("anillo")}`),
      activity: await read("/activity?limit=100"),
      notifications: await read("/notifications"),
      mcpReminders: await tool("core_list_reminders"),
      mcpCalendar: await tool("core_list_calendar"),
      mcpSearch: await tool("core_search", { query: "anillo" }),
    };
  }

  for (const [mode, seers] of [["PRIVATE", ["ana"]], ["RESTRICTED", ["ana", "carlos"]]] as const) {
    it(`RF-NUC-80, RF-NUC-85, RF-LIS-23 CA5, RF-LIS-26 CA1: el recordatorio de una tarea de una lista ${mode} solo lo ven quienes ven la lista, por ninguna vía`, { timeout: 90_000 }, async () => {
      const at = await s.home();
      const { task, list, reminderId } = await scene(at, mode);
      // El aviso de que la comparten sale ahora: a la hora de `NOW` podría llevar más de un día, y ya no se enviaría.
      await deliverPendingPush({ now: new Date() });
      expect((await scanReminders({ now: NOW })).notified).toBeGreaterThan(0);
      await deliver();
      const seersNames = people().filter(([, key]) => (seers as readonly string[]).includes(key)).map(([user]) => user.name).sort();
      expect(pushedTo(TASK)).toEqual(seersNames);
      // Lo demás que ha salido es el aviso de Carlos de que la comparten con él.
      expect(pushedTo()).toEqual([...seersNames, ...(mode === "RESTRICTED" ? ["Carlos"] : [])].sort());
      smtp.mails.length = 0;
      await scanReminders({ now: OVERDUE });
      await deliver(OVERDUE);

      const sees = (key: string) => (seers as readonly string[]).includes(key);
      for (const [user, key] of people()) {
        const all = await everything(at, user);
        const count = (await get(at, user, "/notifications/unread-count")).json;
        const path = H(at.id, `/reminders/${reminderId}`);
        if (sees(key)) {
          for (const where of ["reminders", "byRef", "agenda", "upcoming", "search", "notifications", "mcpReminders", "mcpCalendar", "mcpSearch"]) expect(all[where], `${user.name}: ${where}`).toContain(TASK);
          expect((await user.send("GET", path)).status, user.name).toBe(200);
          expect(await hasUnread(at, user), user.name).toBe(true);
          continue;
        }
        for (const [where, text] of Object.entries(all)) for (const secret of [...SECRETS, task.id, list.id, reminderId]) expect(text, `${user.name}: ${where}`).not.toContain(secret);
        expect(count, user.name).toMatchObject({ count: 0 });
        expect(await hasUnread(at, user), user.name).toBe(false);
        const none = H(at.id, `/reminders/${createId()}`);
        for (const [method, rest, body] of [["GET", ""], ["PATCH", "", { title: "x" }], ["DELETE", ""], ["POST", "/complete", {}], ["POST", "/skip", {}], ["POST", "/snooze", { until: addToPlainDate(DUE, { days: 2 }) }]] as const) {
          const [hidden, missing] = [await user.send(method, `${path}${rest}`, body), await user.send(method, `${none}${rest}`, body)];
          expect([hidden.status, hidden.code], `${user.name}: ${method} ${rest}`).toEqual([missing.status, missing.code]);
          // Eva (LIMITED) puede no tener el permiso: responde lo mismo exista o no.
          if (key !== "eva") expect(hidden.status, `${user.name}: ${method} ${rest}`).toBe(404);
        }
        const denied = await mcp.callTool(await mcp.createKey(user.id, { householdId: at.id }), "core_complete_reminder", { householdId: at.id, reminderId });
        expect(denied.isError, user.name).toBe(true);
        expect(JSON.stringify(denied.data)).not.toContain(TASK);
        // Un aviso concreto de otra persona, tampoco.
        const { id } = await integrationDb().selectFrom("core_notification").select("id").where("householdId", "=", at.id).executeTakeFirstOrThrow();
        expect((await user.send("GET", H(at.id, `/notifications/${id}`))).status, user.name).toBe(404);
      }

      const names = people().filter(([, key]) => sees(key)).map(([user]) => user);
      expect([...new Set(pushedTo())]).toEqual(seersNames);
      // El correo le llega a quien la ve, pero sin decir de qué es: no es algo de todo el hogar.
      expect(mailedTo()).toEqual(names.map((user) => user.email).sort());
      for (const mail of smtp.mails) for (const secret of [...SECRETS, task.id, list.id]) expect(`${[...mail.headers.values()].join("\n")}\n${mail.text}\n${mail.html}`).not.toContain(secret);

      // Se da por hecho: no queda en la actividad, tampoco cuando la lista pasa después al hogar.
      const doneBy = mode === "PRIVATE" ? s.ana : s.carlos;
      await s.ok(doneBy.send("POST", H(at.id, `/reminders/${reminderId}/complete`), {}));
      await s.deliver(at);
      expect(await integrationDb().selectFrom("lists_item").select("isChecked").where("id", "=", task.id).executeTakeFirstOrThrow()).toEqual({ isChecked: true });
      const closed = async (user: Person) => (await get(at, user, "/reminders?status=CLOSED")).text;
      expect(await closed(s.ana)).toContain(TASK);
      expect(await closed(s.mario)).not.toContain(TASK);
      const activityOf = async (user: Person) => (await get(at, user, "/activity?limit=100")).text;
      for (const user of [s.ana, s.mario]) expect(await activityOf(user), user.name).not.toContain("anillo");
      await s.share(at, s.ana, list.id, "HOUSEHOLD");
      for (const user of [s.ana, s.mario]) {
        const text = await activityOf(user);
        expect(text, user.name).not.toContain("anillo");
        expect(text, user.name).not.toContain("core.reminder.completed");
      }
    });
  }

  it("RF-NUC-85, RF-NUC-91: quien pierde el acceso entre el aviso y la entrega no recibe ni push ni correo, y el aviso desaparece de su bandeja", async () => {
    const at = await s.home();
    const { list, task } = await scene(at, "RESTRICTED", { assignedToMemberId: at.carlos });
    await scanReminders({ now: OVERDUE });
    const rows = await integrationDb().selectFrom("core_notification").select(["recipientMemberId", "pushStatus", "emailStatus"]).where("householdId", "=", at.id).where("type", "=", "core.reminder.due").execute();
    expect(rows).toEqual([{ recipientMemberId: at.carlos, pushStatus: "PENDING", emailStatus: "PENDING" }]);
    expect((await get(at, s.carlos, "/notifications")).text).toContain(TASK);

    await s.ok(s.setMembers(at, s.ana, list.id, []));
    await deliver(OVERDUE);
    expect(pushedTo()).not.toContain("Carlos");
    expect(mailedTo()).not.toContain(s.carlos.email);
    for (const [where, text] of Object.entries(await everything(at, s.carlos))) for (const secret of [...SECRETS, task.id]) expect(text, where).not.toContain(secret);
    expect((await get(at, s.carlos, "/notifications/unread-count")).json).toMatchObject({ count: 0 });
    expect(await hasUnread(at, s.carlos)).toBe(false);
  });

  it("RF-LIS-22 CA7, RF-LIS-26, RF-NUC-92: el aviso de lista llena sale por push y por correo solo a quien le toca, y el correo solo nombra la lista si la ve todo el hogar", async () => {
    const at = await s.home();
    const template = "Preparativos de la pedida";
    const { id: templateId } = await s.ok<{ id: string }>(s.ana.send("POST", H(at.id, "/lists/templates"), { name: template, items: [{ name: "Velas" }, { name: "Flores" }] }));
    const context = await s.contextOf(at, s.ana, NOW);
    // El correo de un módulo está apagado mientras nadie lo pida.
    await integrationDb().insertInto("core_notification_preference").values({ id: createId(), householdId: at.id, userId: s.ana.id, scope: "lists", channel: "EMAIL", enabled: true }).execute();
    for (const mode of ["RESTRICTED", "HOUSEHOLD"] as const) {
      const list = await s.newList(at, s.ana, { name: LIST, visibility: mode, ...(mode === "RESTRICTED" ? { sharedWithMemberIds: [at.carlos] } : {}) });
      await seedReplicated([at.id], (trx) => trx.insertInto("lists_item").values(Array.from({ length: MAX_ITEMS_PER_LIST }, (_, index) => ({ id: createId(), householdId: at.id, listId: list.id, name: `Relleno ${index}`, sortOrder: index + 1 }))).execute());
      await setRecurrence(context, { listId: list.id, mode: "APPEND_TEMPLATE", templateId, unit: "DAY", every: 1, anchorDate: DUE });
      await integrationDb().updateTable("core_notification").set({ pushStatus: "SKIPPED", emailStatus: "SKIPPED" }).execute();
      pushes = [];
      smtp.mails.length = 0;
      const now = zonedInstant(addToPlainDate(DUE, { days: 1 }), "06:00", "Europe/Madrid");
      await runDueRecurrences(null, { id: createId(), attempt: 1, signal: new AbortController().signal, now });
      await deliver(now);
      expect(pushedTo(), mode).toEqual(["Ana"]);
      expect(pushes[0], mode).toMatchObject({ title: LIST, data: { path: `/h/${at.id}/lists/${list.id}` } });
      expect(mailedTo(), mode).toEqual([s.ana.email]);
      const mail = smtp.mails.map(({ headers, text, html }) => `${[...headers.values()].join("\n")}\n${text}\n${html}`).join("\n");
      for (const name of [LIST, template, list.id]) {
        if (mode === "HOUSEHOLD") expect(mail, mode).toContain(name);
        else expect(mail, mode).not.toContain(name);
      }
      for (const user of [s.carlos, s.dani, s.mario, s.eva]) expect((await get(at, user, "/notifications")).text, `${mode}: ${user.name}`).not.toContain("lists.recurrence.full");
    }
  });

  it("RF-NUC-80, RF-NUC-134: la exportación de una propietaria que no ve la lista no lleva su recordatorio; la de quien la ve, sí", async () => {
    const at = await s.home();
    const list = await s.newList(at, s.carlos, { name: LIST, type: "TODO", visibility: "RESTRICTED", sharedWithMemberIds: [at.mario] });
    const task = await s.addItem(at, s.carlos, list.id, { name: TASK, dueDate: DUE });
    const reminderId = await reminderOf(task.id);
    const exported = async () => {
      await integrationDb().deleteFrom("core_household_export").where("householdId", "=", at.id).execute();
      await s.ok(s.ana.send("POST", H(at.id, "/exports")));
      await runExports({ now: new Date(), signal: new AbortController().signal });
      const { id } = (await get(at, s.ana, "/exports/current")).json["export"] as { id: string };
      return [...readZip((await s.raw(s.ana, "GET", H(at.id, `/exports/${id}/download`))).bytes).values()].map(String).join("\n");
    };
    const text = await exported();
    for (const secret of [...SECRETS, task.id, reminderId]) expect(text).not.toContain(secret);
    await s.ok(s.setMembers(at, s.carlos, list.id, [at.mario, at.ana]));
    expect(await exported()).toContain(reminderId);
  });

  it("RF-NUC-80, RF-NUC-85 (falla en cerrado): sin una regla que diga quién ve la entidad, su recordatorio y sus avisos no los ve nadie; los de los demás módulos siguen igual", async () => {
    const at = await s.home();
    const { task } = await scene(at, "RESTRICTED");
    // Una tarea del hogar, de un módulo cuyas entidades ve todo el que ve el módulo.
    await s.ok(s.ana.send("PUT", H(at.id, "/modules/maintenance"), { enabled: true }));
    const chore = "Regar las plantas de la terraza";
    await s.ok(s.ana.send("POST", H(at.id, "/maintenance/chores"), { title: chore, dueDate: DUE, showInCalendar: true, recurrence: { unit: "WEEK", every: 1, anchor: "DUE" } }));
    for (const [user] of people()) {
      const all = await everything(at, user);
      for (const where of ["reminders", "agenda", "upcoming", "mcpReminders", "mcpCalendar"]) expect(all[where], `${user.name}: ${where}`).toContain(chore);
    }
    expect((await get(at, s.ana, "/reminders")).text).toContain(TASK);

    configureEntityVisibility({ descriptors: registry.descriptors, visibility: [] });
    await scanReminders({ now: NOW });
    await deliver(later(1));
    for (const [user] of people()) {
      const all = await everything(at, user);
      for (const where of ["reminders", "agenda", "upcoming", "notifications", "mcpReminders", "mcpCalendar"]) expect(all[where], `${user.name}: ${where}`).not.toContain(TASK);
      expect(all["reminders"], user.name).toContain(chore);
    }
    expect(await integrationDb().selectFrom("core_notification").select("id").where("refId", "=", task.id).execute()).toEqual([]);
    expect(pushes.filter((push) => JSON.stringify(push).includes("anillo"))).toEqual([]);
  });
});
