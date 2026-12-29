import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Reminder, ReminderClosed } from "@fogarr/core/contract";
import { addToPlainDate, startOfDayUtc, toPlainTime, todayIn, zonedInstant } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv, SERVER_VERSION } from "@/core/config";
import { tenantDb } from "@/core/db";
import { costTools } from "@/core/mcp";
import { scanReminders } from "@/core/reminders";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness } from "@/core/testing/mcp";
import { onReminderCompleted as onPetReminderCompleted } from "@/modules/pets/server/reminder-events";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Servidor MCP de extremo a extremo contra PostgreSQL REAL, con el cliente del SDK. Aquí, el
// protocolo, la credencial y las herramientas del núcleo; las de cada módulo, en
// `mcp-expenses.int.test.ts` y `mcp-lists.int.test.ts`.

const ORIGIN = "https://fogarr.test";

describe.skipIf(!integrationDatabaseAvailable())("servidor MCP: protocolo y núcleo (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-mcp-"));
  const mcp = createMcpHarness(() => app);

  const start = async () => {
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
  };
  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_mcp");
    await start();
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const post = (headers: Record<string, string>, body: unknown = LIST, method = "POST") =>
    app.request("/api/mcp", {
      method,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });
  const toolNames = async (key: string) => {
    const client = await mcp.connect(key);
    const { tools } = await client.listTools();
    await client.close();
    return tools;
  };

  it("RF-NUC-143: solo una clave de API vale; sin credencial, con cookie, con una credencial de dispositivo o con una clave falsa, el mismo 401", async () => {
    const attempts = [{}, { cookie: "__Secure-fogarr_session=algo" }, { authorization: "Bearer fgd_a_abc" }, { authorization: `Bearer fgr_${"a".repeat(43)}` }, { authorization: "Basic abc" }];
    for (const [index, headers] of attempts.entries()) {
      const response = await post({ "x-forwarded-for": `10.0.0.${index + 1}`, ...headers });
      expect(response.status, JSON.stringify(headers)).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED", status: 401 });
    }
    const ana = await mcp.household();
    const response = await post({ authorization: `Bearer ${ana.key}` });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await integrationDb().updateTable("core_api_key").set({ revokedAt: new Date(), revokedReason: "USER" }).where("userId", "=", ana.userId).execute();
    expect((await post({ authorization: `Bearer ${ana.key}` })).status).toBe(401);
  });

  it("RF-NUC-143 (bordes): otro origen 403, GET y DELETE 405, JSON roto y lotes 400", async () => {
    const { key } = await mcp.household();
    const authorization = `Bearer ${key}`;
    expect((await post({ authorization, origin: "https://otra.web" })).status).toBe(403);
    expect((await post({ authorization, origin: ORIGIN })).status).toBe(200);
    for (const method of ["GET", "DELETE"]) {
      const response = await post({ authorization }, undefined, method);
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
      expect((await post({ "x-forwarded-for": "10.0.1.1" }, undefined, method)).status).toBe(401);
    }
    expect((await post({ authorization }, "{roto")).status).toBe(400);
    expect((await post({ authorization }, [LIST, LIST])).status).toBe(400);
  });

  it("RF-NUC-143: sin estado: un cliente sigue funcionando tras reiniciar el servidor, sin volver a inicializarse", async () => {
    const { key } = await mcp.household();
    const client = await mcp.connect(key);
    await deps.jobs.stop();
    await start();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("core_ping");
    await client.close();
  });

  it("RF-NUC-144: tools/list: con clave sin límite, todas y con householdId obligatorio; limitada, solo las de sus módulos activos y householdId opcional", async () => {
    const ana = await mcp.household({ modules: ["expenses", "lists"] });
    const open = await toolNames(ana.key);
    expect(open.map((tool) => tool.name).sort()).toEqual([...deps.mcpToolNames].sort());
    for (const tool of open) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBeTypeOf("boolean");
      if (["core_ping", "core_list_households"].includes(tool.name)) continue;
      expect(tool.inputSchema.required, tool.name).toContain("householdId");
      expect(tool.inputSchema["additionalProperties"], tool.name).toBe(false);
    }
    await mcp.setModule(ana.householdId, "lists", false);
    const scoped = await toolNames(await mcp.createKey(ana.userId, { householdId: ana.householdId }));
    const names = scoped.map((tool) => tool.name);
    expect(names).toContain("core_ping");
    expect(names.some((name) => name.startsWith("lists_"))).toBe(false);
    expect(names.filter((name) => name.startsWith("expenses_"))).toEqual(open.map((tool) => tool.name).filter((name) => name.startsWith("expenses_")));
    for (const tool of scoped) expect(tool.inputSchema.required ?? [], tool.name).not.toContain("householdId");
  });

  it("RF-NUC-144: quien deja el hogar de su clave limitada no ve ninguna herramienta", async () => {
    const ana = await mcp.household();
    const luis = await mcp.join(ana.householdId, "MEMBER", "Luis");
    const scoped = await mcp.createKey(luis.userId, { householdId: ana.householdId });
    expect((await toolNames(scoped)).length).toBeGreaterThan(3);
    await integrationDb().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", luis.memberId).execute();
    expect(await toolNames(scoped)).toEqual([]);
  });

  it("RF-NUC-145: core_ping dice quién es, el límite de la clave y la versión", async () => {
    const ana = await mcp.household({ name: "Casa de Ana" });
    expect(await mcp.ok(ana.key, "core_ping")).toEqual({ user: { id: ana.userId, name: "Ana" }, keyScope: { household: null }, serverVersion: SERVER_VERSION });
    const scoped = await mcp.createKey(ana.userId, { householdId: ana.householdId });
    expect(await mcp.ok(scoped, "core_ping")).toMatchObject({ keyScope: { household: { id: ana.householdId, name: "Casa de Ana" } } });
  });

  it("RF-NUC-145: core_list_households: solo los míos, con mi rol y sus módulos activos; con clave limitada, solo el suyo", async () => {
    const ana = await mcp.household({ name: "Una", modules: ["lists"] });
    const other = await mcp.household({ name: "Otra" });
    await integrationDb().insertInto("core_member").values({ id: `${ana.memberId}b`, householdId: other.householdId, userId: ana.userId, displayName: "Ana", role: "LIMITED" }).execute();
    await mcp.household({ name: "Ajena" });
    const { items } = await mcp.ok<{ items: Array<{ id: string; role: string; status: string; modules: Array<{ id: string }> }> }>(ana.key, "core_list_households");
    expect(items.map((item) => [item.id, item.role, item.status, item.modules.map((module) => module.id)])).toEqual([
      [ana.householdId, "OWNER", "ACTIVE", ["lists"]],
      [other.householdId, "LIMITED", "ACTIVE", ["expenses", "lists"]],
    ]);
    const scoped = await mcp.createKey(ana.userId, { householdId: other.householdId });
    const limited = await mcp.ok<{ items: Array<{ id: string }> }>(scoped, "core_list_households");
    expect(limited.items.map((item) => item.id)).toEqual([other.householdId]);
  });

  it("RF-NUC-144, RF-NUC-145: core_get_household: miembros con su memberId; hogar ajeno o fuera del límite de la clave, el mismo NOT_FOUND que uno inexistente; con clave limitada, householdId sobra", async () => {
    const ana = await mcp.household();
    const luis = await mcp.join(ana.householdId, "LIMITED", "Luis");
    const stranger = await mcp.household();
    const detail = await mcp.ok(luis.key, "core_get_household", { householdId: ana.householdId });
    expect(detail).toMatchObject({
      id: ana.householdId,
      currency: "EUR",
      me: { memberId: luis.memberId, role: "LIMITED" },
      members: [
        { memberId: ana.memberId, name: "Ana", role: "OWNER" },
        { memberId: luis.memberId, name: "Luis", role: "LIMITED" },
      ],
    });
    const missing = await mcp.callTool(ana.key, "core_get_household", { householdId: "no-existe" });
    expect(missing.code).toBe("NOT_FOUND");
    expect(await mcp.callTool(stranger.key, "core_get_household", { householdId: ana.householdId })).toEqual(missing);

    // Ana es miembro de los dos hogares, pero su clave está limitada a uno.
    await integrationDb().insertInto("core_member").values({ id: `${ana.memberId}c`, householdId: stranger.householdId, userId: ana.userId, displayName: "Ana", role: "MEMBER" }).execute();
    const scoped = await mcp.createKey(ana.userId, { householdId: ana.householdId });
    expect(await mcp.callTool(scoped, "core_get_household", { householdId: stranger.householdId })).toEqual(missing);
    expect(await mcp.ok(scoped, "core_get_household")).toMatchObject({ id: ana.householdId });

    const invalid = await mcp.callTool(ana.key, "core_get_household", {});
    expect(invalid.code).toBe("VALIDATION_ERROR");
    expect(invalid.data).toMatchObject({ error: { data: { issues: [{ path: "householdId" }] } } });
  });

  // ---------------------------------------------------------------------- recordatorios

  const day = (offset: number) => addToPlainDate(todayIn("Europe/Madrid", new Date()), { days: offset });
  type Page = { items: Reminder[]; nextCursor: string | null };
  const reminderRows = (householdId: string) => integrationDb().selectFrom("core_reminder").selectAll().where("householdId", "=", householdId).execute();

  it("RF-NUC-145, RF-NUC-84: crear, listar y completar un recordatorio que se repite: lo mismo que ve la API, con su siguiente", async () => {
    const ana = await mcp.household();
    const luis = await mcp.join(ana.householdId, "LIMITED", "Luis");
    const { householdId } = ana;
    const created = await mcp.ok<Reminder>(ana.key, "core_create_reminder", {
      householdId,
      title: "Revisar la caldera",
      notes: "Llamar antes",
      dueDate: day(-2),
      recurrence: { unit: "MONTH", every: 1, anchor: "COMPLETION" },
      leadTimes: [1440],
      assigneeMemberIds: [luis.memberId],
      idempotencyKey: "caldera-1",
    });
    expect(created).toMatchObject({ title: "Revisar la caldera", notes: "Llamar antes", dueOn: day(-2), overdue: true, status: "PENDING", kind: "core.manual", createdByMemberId: ana.memberId, assigneeMemberIds: [luis.memberId] });
    const dueAt = `${day(3)}T18:30:00+01:00`;
    const timed = await mcp.ok<Reminder>(luis.key, "core_create_reminder", { householdId, title: "Sacar la basura", dueAt, idempotencyKey: "basura-1" });
    expect(timed).toMatchObject({ dueDate: null, dueAt: new Date(dueAt).toISOString(), leadTimes: [10080, 1440], assigneeMemberIds: [] });

    const list = (args: Record<string, unknown> = {}) => mcp.ok<Page>(luis.key, "core_list_reminders", { householdId, ...args });
    const all = await list();
    expect(all.items.map((item) => item.id)).toEqual([created.id, timed.id]);
    const api = await app.request(`/api/v1/households/${householdId}/reminders`, { headers: { authorization: `Bearer ${luis.key}` } });
    // Lo mismo que la API, más la hora del hogar (la que escribe el aviso).
    const { items: fromApi, nextCursor } = (await api.json()) as Page;
    expect(all).toEqual({ items: fromApi.map((item) => ({ ...item, dueTime: item.id === timed.id ? toPlainTime(new Date(dueAt), "Europe/Madrid") : null })), nextCursor });
    const first = await list({ limit: 1 });
    expect(first.items.map((item) => item.id)).toEqual([created.id]);
    expect((await list({ limit: 1, cursor: first.nextCursor })).items.map((item) => item.id)).toEqual([timed.id]);
    expect((await list({ from: day(0), to: day(3) })).items.map((item) => item.id)).toEqual([timed.id]);
    expect((await list({ assigneeMemberId: luis.memberId })).items.map((item) => item.id)).toEqual([created.id]);

    const done = await mcp.ok<ReminderClosed>(luis.key, "core_complete_reminder", { householdId, reminderId: created.id, completedOn: day(-1) });
    expect(done.reminder).toMatchObject({ status: "DONE", completedOn: day(-1), completedByMemberId: luis.memberId });
    expect(done.next).toMatchObject({ title: "Revisar la caldera", dueOn: addToPlainDate(day(-1), { months: 1 }), status: "PENDING" });
    // Es de intención: completarlo otra vez, sin clave de reintento, no crea otro siguiente.
    const again = await mcp.ok<ReminderClosed>(luis.key, "core_complete_reminder", { householdId, reminderId: created.id });
    expect([again.reminder.completedOn, again.next?.id]).toEqual([day(-1), done.next?.id]);
    expect(await reminderRows(householdId)).toHaveLength(3);
    expect((await list({ status: "CLOSED" })).items.map((item) => item.id)).toEqual([created.id]);
  });

  it("RF-NUC-145, RF-NUC-144 (reintento): crear exige idempotencyKey y, con la misma, hay UN recordatorio, también a la vez y tras perder la respuesta guardada; con otros datos, CONFLICT", async () => {
    const ana = await mcp.household();
    const { householdId } = ana;
    const args = { householdId, title: "Pagar el IBI", dueDate: day(5), idempotencyKey: "ibi-1" };
    expect((await mcp.callTool(ana.key, "core_create_reminder", { ...args, idempotencyKey: undefined })).code).toBe("VALIDATION_ERROR");
    const replies = await Promise.all([1, 2, 3].map(() => mcp.callTool<Reminder>(ana.key, "core_create_reminder", args)));
    const ok = replies.filter((reply) => !reply.isError);
    expect(ok.length).toBeGreaterThan(0);
    expect(new Set(ok.map((reply) => reply.data.id)).size).toBe(1);
    expect(await reminderRows(householdId)).toHaveLength(1);
    expect((await mcp.callTool(ana.key, "core_create_reminder", { ...args, title: "Otro" })).code).toBe("CONFLICT");
    const lost = await integrationDb().deleteFrom("core_idempotency_key").where("householdId", "=", householdId).executeTakeFirst();
    expect(Number(lost.numDeletedRows)).toBe(1);
    expect((await mcp.ok<Reminder>(ana.key, "core_create_reminder", args)).id).toBe(ok[0]?.data.id);
    await integrationDb().deleteFrom("core_idempotency_key").where("householdId", "=", householdId).execute();
    expect((await mcp.callTool(ana.key, "core_create_reminder", { ...args, title: "Otro" })).code).toBe("CONFLICT");
    expect(await reminderRows(householdId)).toHaveLength(1);
  });

  it("RF-NUC-145, RF-NUC-144 (límites): hogar ajeno, entrada mal escrita, rol sin permiso y hogar archivado no crean ni completan nada", async () => {
    const ana = await mcp.household();
    const stranger = await mcp.household();
    const guest = await mcp.join(ana.householdId, "GUEST", "Gus");
    const { householdId } = ana;
    const base = { householdId, title: "Regar", dueDate: day(1) };
    const reminder = await mcp.ok<Reminder>(ana.key, "core_create_reminder", { ...base, idempotencyKey: "k0" });
    const calls: Array<[string, Record<string, unknown>]> = [
      ["core_list_reminders", { householdId }],
      ["core_create_reminder", { ...base, idempotencyKey: "k1" }],
      ["core_complete_reminder", { householdId, reminderId: reminder.id }],
    ];
    for (const [name, args] of calls) {
      expect((await mcp.callTool(stranger.key, name, args)).code, name).toBe("NOT_FOUND");
      expect((await mcp.callTool(guest.key, name, args)).code, name).toBe("FORBIDDEN");
    }
    // Un id de otro hogar dentro del propio tampoco.
    expect((await mcp.callTool(stranger.key, "core_complete_reminder", { householdId: stranger.householdId, reminderId: reminder.id })).code).toBe("NOT_FOUND");

    const invalid: Array<Record<string, unknown>> = [
      { householdId, title: "Regar" },
      { ...base, dueAt: `${day(1)}T10:00:00Z` },
      { ...base, dueDate: "15/01/2027" },
      { ...base, date: day(1) },
      { ...base, recurrence: { unit: "DAY", every: 1, anchor: "DUE", interval: 2 } },
      { ...base, leadTimes: [60] },
      { ...base, assigneeMemberIds: [stranger.memberId] },
    ];
    for (const [index, args] of invalid.entries()) {
      expect((await mcp.callTool(ana.key, "core_create_reminder", { ...args, idempotencyKey: `malo-${index}` })).code, JSON.stringify(args)).toBe("VALIDATION_ERROR");
    }
    expect((await mcp.callTool(ana.key, "core_complete_reminder", { householdId, reminderId: reminder.id, completedOn: day(5) })).code).toBe("VALIDATION_ERROR");

    await mcp.setStatus(householdId, "ARCHIVED");
    expect(await mcp.ok(ana.key, "core_list_reminders", { householdId })).toEqual({ items: [], nextCursor: null });
    for (const [name, args] of calls.slice(1)) expect((await mcp.callTool(ana.key, name, args)).code, name).toBe("HOUSEHOLD_NOT_WRITABLE");
    expect((await reminderRows(householdId)).map((row) => [row.id, row.status])).toEqual([[reminder.id, "PENDING"]]);
  });

  it("RF-NUC-145, RF-NUC-84: el recordatorio de un módulo sale y se completa solo mientras el módulo está activo", async () => {
    const ana = await mcp.household({ modules: ["vehicles"] });
    const { householdId } = ana;
    const reminderId = createId();
    await integrationDb()
      .insertInto("core_reminder")
      .values({ id: reminderId, householdId, kind: "vehicles.itv", refModule: "vehicles", refType: "vehicle", refId: "coche", title: "ITV", dueDate: day(4), leadTimes: [1440], noticedUntil: new Date(), updatedAt: new Date() })
      .execute();
    const list = () => mcp.ok<Page>(ana.key, "core_list_reminders", { householdId, refModule: "vehicles" });
    expect((await list()).items.map((item) => item.id)).toEqual([reminderId]);
    await mcp.setModule(householdId, "vehicles", false);
    expect((await list()).items).toEqual([]);
    expect((await mcp.callTool(ana.key, "core_complete_reminder", { householdId, reminderId })).code).toBe("NOT_FOUND");
    await mcp.setModule(householdId, "vehicles", true);
    expect((await mcp.ok<ReminderClosed>(ana.key, "core_complete_reminder", { householdId, reminderId })).reminder.status).toBe("DONE");
  });

  type Timed = Reminder & { dueTime: string | null };
  type Closed = { reminder: Timed; next: Timed | null };
  const weekly = { unit: "WEEK", every: 1, anchor: "DUE" };
  const insertReminder = async (householdId: string, values: { kind: string; refModule: string; refType: string; refId: string; title: string } & Record<string, unknown>) => {
    const id = createId();
    await integrationDb()
      .insertInto("core_reminder")
      .values({ id, householdId, leadTimes: [], noticedUntil: new Date(Date.now() - 86_400_000), updatedAt: new Date(), ...values })
      .execute();
    return id;
  };

  it("RF-NUC-145, RF-NUC-83: posponer calla los avisos hasta entonces sin mover la fecha; repetirlo deja el último; en el pasado o ya cerrado, no", async () => {
    const ana = await mcp.household();
    const { householdId } = ana;
    const created = await mcp.ok<Reminder>(ana.key, "core_create_reminder", { householdId, title: "Llamar al fontanero", dueDate: day(0), idempotencyKey: "f1" });
    const snooze = (until: string) => mcp.callTool<Timed>(ana.key, "core_snooze_reminder", { householdId, reminderId: created.id, until });
    const tomorrow = zonedInstant(day(1), "09:00", "Europe/Madrid").toISOString();
    expect((await snooze(day(1))).data).toMatchObject({ id: created.id, status: "PENDING", dueOn: day(0), snoozedUntil: tomorrow });
    expect((await snooze(day(1))).data).toMatchObject({ snoozedUntil: tomorrow });
    const later = zonedInstant(day(2), "18:30", "Europe/Madrid").toISOString();
    expect((await snooze(later)).data).toMatchObject({ dueOn: day(0), snoozedUntil: later });
    for (const until of [day(-1), "mañana"]) expect((await snooze(until)).code, until).toBe("VALIDATION_ERROR");
    await mcp.ok(ana.key, "core_complete_reminder", { householdId, reminderId: created.id });
    expect((await snooze(day(3))).code).toBe("REMINDER_NOT_PENDING");
    expect(await reminderRows(householdId)).toHaveLength(1);
  });

  it("RF-NUC-145, RF-NUC-168 (c): omitir cierra esta vez, crea UNA siguiente y pasa el turno una vez; repetirlo no omite la siguiente", async () => {
    const ana = await mcp.household();
    const luis = await mcp.join(ana.householdId, "LIMITED", "Luis");
    const { householdId } = ana;
    const created = await app.request(`/api/v1/households/${householdId}/reminders`, {
      method: "POST",
      headers: { authorization: `Bearer ${ana.key}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "Limpiar", dueDate: day(0), recurrence: weekly, rotation: { mode: "OCCURRENCE", memberIds: [ana.memberId, luis.memberId] } }),
    });
    const { id: reminderId } = (await created.json()) as Reminder;
    // Posponer no mueve el turno.
    expect(await mcp.ok(ana.key, "core_snooze_reminder", { householdId, reminderId, until: day(1) })).toMatchObject({ assigneeMemberIds: [ana.memberId] });
    const args = { householdId, reminderId, idempotencyKey: "omitir-1" };
    const skipped = await mcp.ok<Closed>(luis.key, "core_skip_reminder", args);
    expect(skipped).toMatchObject({ reminder: { status: "SKIPPED", completedByMemberId: luis.memberId, completedOn: null }, next: { dueOn: day(7), status: "PENDING", assigneeMemberIds: [luis.memberId] } });
    expect(await mcp.ok(luis.key, "core_skip_reminder", args)).toEqual(skipped);
    expect((await mcp.callTool(luis.key, "core_skip_reminder", { householdId, reminderId })).code).toBe("REMINDER_NOT_PENDING");
    expect((await mcp.callTool(luis.key, "core_complete_reminder", { householdId, reminderId })).code).toBe("REMINDER_NOT_PENDING");
    expect(await reminderRows(householdId)).toHaveLength(2);
    // Con turno no hay asignados fijos.
    expect((await mcp.callTool(ana.key, "core_update_reminder", { householdId, reminderId: skipped.next?.id, assigneeMemberIds: [ana.memberId] })).code).toBe("VALIDATION_ERROR");

    const once = await mcp.ok<Reminder>(ana.key, "core_create_reminder", { householdId, title: "Una vez", dueDate: day(1), idempotencyKey: "u1" });
    expect(await mcp.ok(ana.key, "core_skip_reminder", { householdId, reminderId: once.id })).toMatchObject({ reminder: { status: "SKIPPED" }, next: null });
  });

  it("RF-NUC-145, RF-NUC-84: editar cambia solo lo que se envía; una fecha nueva mueve la serie; ya cerrado, no", async () => {
    const ana = await mcp.household();
    const luis = await mcp.join(ana.householdId, "MEMBER", "Luis");
    const { householdId } = ana;
    const created = await mcp.ok<Reminder>(ana.key, "core_create_reminder", { householdId, title: "Regar", notes: "Poca agua", dueDate: day(1), recurrence: weekly, idempotencyKey: "r1" });
    const update = (args: Record<string, unknown>, key = ana.key) => mcp.callTool<Timed>(key, "core_update_reminder", { householdId, reminderId: created.id, ...args });
    expect((await update({ title: "Regar el patio", assigneeMemberIds: [luis.memberId] })).data).toMatchObject({ title: "Regar el patio", notes: "Poca agua", dueOn: day(1), recurrence: weekly, assigneeMemberIds: [luis.memberId] });
    expect((await update({ dueAt: zonedInstant(day(3), "18:30", "Europe/Madrid").toISOString() }, luis.key)).data).toMatchObject({ dueOn: day(3), dueTime: "18:30", dueDate: null });
    expect((await update({ dueDate: day(4), notes: null, assigneeMemberIds: [] })).data).toMatchObject({ dueOn: day(4), dueTime: null, notes: null, assigneeMemberIds: [] });
    // Luis ya no está asignado ni lo creó.
    expect((await update({ title: "Otro" }, luis.key)).code).toBe("FORBIDDEN");
    for (const args of [{ dueDate: day(5), dueAt: `${day(5)}T10:00:00Z` }, { title: "" }, { recurrence: null }, { leadTimes: [60] }]) expect((await update(args)).code, JSON.stringify(args)).toBe("VALIDATION_ERROR");
    const done = await mcp.ok<Closed>(ana.key, "core_complete_reminder", { householdId, reminderId: created.id });
    expect(done.next).toMatchObject({ title: "Regar el patio", dueOn: day(11) });
    expect((await update({ title: "Tarde" })).code).toBe("REMINDER_NOT_PENDING");
  });

  it("RF-NUC-145, RF-NUC-144 (límites): posponer, omitir y editar: otro hogar 404, sin permiso 403, clave de solo lectura y hogar archivado, no", async () => {
    const ana = await mcp.household();
    const stranger = await mcp.household();
    const guest = await mcp.join(ana.householdId, "GUEST", "Gus");
    const limited = await mcp.join(ana.householdId, "LIMITED", "Luis");
    const { householdId } = ana;
    const { id: reminderId } = await mcp.ok<Reminder>(ana.key, "core_create_reminder", { householdId, title: "Regar", dueDate: day(1), idempotencyKey: "k0" });
    const calls: Array<[string, Record<string, unknown>]> = [
      ["core_snooze_reminder", { reminderId, until: day(2) }],
      ["core_skip_reminder", { reminderId }],
      ["core_update_reminder", { reminderId, title: "Otro" }],
    ];
    const readOnly = await mcp.createKey(ana.userId);
    await integrationDb().updateTable("core_api_key").set({ readOnly: true }).where("prefix", "=", readOnly.slice(0, 8)).where("userId", "=", ana.userId).execute();
    for (const [name, args] of calls) {
      expect((await mcp.callTool(stranger.key, name, { ...args, householdId })).code, name).toBe("NOT_FOUND");
      expect((await mcp.callTool(stranger.key, name, { ...args, householdId: stranger.householdId })).code, name).toBe("NOT_FOUND");
      expect((await mcp.callTool(guest.key, name, { ...args, householdId })).code, name).toBe("FORBIDDEN");
      expect((await mcp.callTool(readOnly, name, { ...args, householdId })).code, name).toBe("API_KEY_READ_ONLY");
    }
    // LIMITED marca, pero no edita.
    expect((await mcp.callTool(limited.key, "core_update_reminder", { householdId, reminderId, title: "Otro" })).code).toBe("FORBIDDEN");
    await mcp.setStatus(householdId, "ARCHIVED");
    for (const [name, args] of calls) expect((await mcp.callTool(ana.key, name, { ...args, householdId })).code, name).toBe("HOUSEHOLD_NOT_WRITABLE");
    expect(await reminderRows(householdId)).toMatchObject([{ id: reminderId, status: "PENDING", title: "Regar", snoozedUntil: null }]);
  });

  it("RF-NUC-145, RF-NUC-175: lo que gobierna un módulo se pospone y se omite, pero editarlo o completarlo sin registro dice con qué herramienta seguir", async () => {
    const ana = await mcp.household({ modules: ["lists", "pets", "vehicles"] });
    const { householdId } = ana;
    type Failure = { error: { message: string; data: { instead: string; path: string; entityId: string } } };
    const fail = async (name: string, args: Record<string, unknown>, code: string) => {
      const reply = await mcp.callTool<Failure>(ana.key, name, { householdId, ...args });
      expect(reply.code).toBe(code);
      const { data, message } = reply.data.error;
      expect(message).toBe(data.instead);
      // Toda herramienta que se nombra existe.
      for (const tool of data.instead.match(/\b(core|lists|pets|maintenance|vehicles|expenses)_[a-z_]+/g) ?? []) expect(deps.mcpToolNames).toContain(tool);
      return data;
    };
    const { id: listId } = await mcp.ok<{ id: string }>(ana.key, "lists_create_list", { householdId, name: "Tareas", type: "TODO", idempotencyKey: "l1" });
    const { item } = await mcp.ok<{ item: { id: string } }>(ana.key, "lists_add_item", { householdId, listId, name: "Pintar", dueDate: day(2), idempotencyKey: "i1" });
    const [todo] = (await mcp.ok<Page>(ana.key, "core_list_reminders", { householdId, refModule: "lists" })).items;
    expect(todo).toMatchObject({ canUpdate: false, ref: { entityId: item.id } });
    const list = await fail("core_update_reminder", { reminderId: todo?.id, dueDate: day(3) }, "REMINDER_NOT_MANUAL");
    expect(list).toMatchObject({ entityId: item.id, path: todo?.path });
    expect(list.instead).toContain("lists_update_item");
    await mcp.ok(ana.key, "lists_update_item", { householdId, listId, itemId: list.entityId, dueDate: day(3) });
    expect((await mcp.ok<Page>(ana.key, "core_list_reminders", { householdId, refId: item.id })).items).toMatchObject([{ id: todo?.id, dueOn: day(3) }]);

    const itv = await insertReminder(householdId, { kind: "vehicles.itv", refModule: "vehicles", refType: "vehicle", refId: "coche", title: "ITV", dueDate: day(4) });
    expect((await fail("core_update_reminder", { reminderId: itv, dueDate: day(9) }, "REMINDER_NOT_MANUAL")).instead).toContain("core_snooze_reminder");

    const plan = await insertReminder(householdId, { kind: "pets.carePlan", refModule: "pets", refType: "carePlan", refId: "pauta", title: "Pauta A", dueDate: day(0) });
    const needs = await fail("core_complete_reminder", { reminderId: plan }, "REMINDER_NEEDS_RECORD");
    expect(needs).toMatchObject({ entityId: "pauta", path: `/h/${householdId}/pets/care-plans/pauta/record` });
    expect(needs.instead).toContain("pets_record_vaccination");
    expect(await mcp.ok(ana.key, "core_snooze_reminder", { householdId, reminderId: plan, until: day(1) })).toMatchObject({ status: "PENDING", dueOn: day(0) });
    expect((await fail("core_skip_reminder", { reminderId: plan }, "REMINDER_NOT_SKIPPABLE")).instead).toContain("core_snooze_reminder");
    const visit = await insertReminder(householdId, { kind: "pets.vetVisit", refModule: "pets", refType: "vetVisit", refId: "cita", title: "Cita A", dueDate: day(1) });
    expect((await fail("core_skip_reminder", { reminderId: visit }, "REMINDER_NOT_SKIPPABLE")).instead).toContain("pets_record_vet_visit");
    expect((await reminderRows(householdId)).filter((row) => [plan, visit].includes(row.id)).map((row) => row.status)).toEqual(["PENDING", "PENDING"]);
    expect(await mcp.ok(ana.key, "core_skip_reminder", { householdId, reminderId: itv })).toMatchObject({ reminder: { status: "SKIPPED", canSkip: true }, next: null });
  });

  it("RF-NUC-145 (visita al veterinario, solo descrito): completar su aviso lo cierra pero NO da la visita por hecha, y la herramienta avisa de ello", async () => {
    const ana = await mcp.household({ modules: ["pets"] });
    const { householdId } = ana;
    const [petId, visitId] = [createId(), createId()];
    await integrationDb().insertInto("pets_pet").values({ id: petId, householdId, name: "Luna", speciesKey: "dog" }).execute();
    await integrationDb().insertInto("pets_vet_visit").values({ id: visitId, householdId, petId, reason: "CHECKUP", status: "SCHEDULED", visitDate: day(0) }).execute();
    const reminderId = await insertReminder(householdId, { kind: "pets.vetVisit", refModule: "pets", refType: "vetVisit", refId: visitId, dedupeKey: `pets:vetVisit:${visitId}`, title: "Luna: visita al veterinario", dueDate: day(0) });
    expect(await mcp.ok(ana.key, "core_complete_reminder", { householdId, reminderId })).toMatchObject({ reminder: { status: "DONE" } });
    // Y entregado el evento, el módulo tampoco la cierra.
    const payload = { reminderId, kind: "pets.vetVisit", ref: { moduleId: "pets", entityType: "vetVisit", entityId: visitId }, dedupeKey: `pets:vetVisit:${visitId}`, origin: "USER" };
    const now = new Date();
    await onPetReminderCompleted({ id: createId(), event: "core.reminder.completed", payload, householdId, actor: { kind: "api", memberId: ana.memberId }, occurredAt: now, now, db: tenantDb(integrationDb(), householdId) });
    expect(await integrationDb().selectFrom("pets_vet_visit").select("status").where("id", "=", visitId).executeTakeFirstOrThrow()).toEqual({ status: "SCHEDULED" });
    const complete = (await toolNames(ana.key)).find((tool) => tool.name === "core_complete_reminder");
    expect(complete?.description).toMatch(/pets\.vetVisit.*pets_record_vet_visit/);
  });

  it("RF-NUC-145, RF-NUC-81: con la fecha, la hora y el enlace de un aviso se encuentra SU recordatorio, aunque otros se llamen igual o la serie ya haya avanzado", async () => {
    const ana = await mcp.household({ modules: ["pets"] });
    const { householdId } = ana;
    const at = (offset: number, time: string) => zonedInstant(day(offset), time, "Europe/Madrid");
    const noon = startOfDayUtc(day(0), "Europe/Madrid").getTime() + 12 * 3_600_000;
    // Las tomas de una misma medicación comparten título y enlace: solo las distingue la hora.
    const dose = (dueAt: Date, extra: Record<string, unknown> = {}) =>
      insertReminder(householdId, { kind: "pets.medication.dose", refModule: "pets", refType: "medication", refId: "medicacion", title: "Luna: Pastilla", dueAt, missedPolicy: "CONFIRM", overdueNotifyMinutes: 60, noticedUntil: new Date(noon - 6 * 3_600_000), ...extra });
    const morning = await dose(at(0, "08:00"));
    const midday = await dose(at(0, "11:30"));
    await dose(at(1, "08:00"));
    const trash = await mcp.ok<Reminder>(ana.key, "core_create_reminder", { householdId, title: "Basura", dueDate: day(0), recurrence: weekly, idempotencyKey: "b1" });
    await mcp.ok(ana.key, "core_create_reminder", { householdId, title: "Basura", dueDate: day(3), leadTimes: [], idempotencyKey: "b2" });
    await integrationDb().updateTable("core_reminder").set({ noticedUntil: new Date(noon - 6 * 3_600_000) }).where("id", "=", trash.id).execute();
    await scanReminders({ now: new Date(noon) });

    const response = await app.request(`/api/v1/households/${householdId}/notifications`, { headers: { authorization: `Bearer ${ana.key}` } });
    const notices = ((await response.json()) as { items: Array<{ title: string; body: string; path: string | null }> }).items;
    const find = async (args: Record<string, unknown>) => (await mcp.ok<{ items: Timed[] }>(ana.key, "core_list_reminders", { householdId, from: day(0), to: day(0), ...args })).items;
    /** Lo que haría el modelo: el id del enlace y la hora del texto. */
    const refIdOf = (path: string | null) => path?.split("/").at(-1);
    const titled = (title: string) => {
      const found = notices.filter((notice) => notice.title === title);
      expect(found, JSON.stringify(notices)).toHaveLength(1);
      return found[0] as (typeof notices)[number];
    };

    const due = titled("Luna: Pastilla");
    expect(due.body).toContain("11:30");
    expect((await find({ refId: refIdOf(due.path) })).map((item) => [item.id, item.dueTime])).toEqual([[midday, "11:30"]]);
    const missed = titled("Sin confirmar: Luna: Pastilla");
    expect(missed.body).toMatch(/0?8:00/);
    expect((await find({ refId: refIdOf(missed.path), status: "UNCONFIRMED" })).map((item) => [item.id, item.dueTime])).toEqual([[morning, "08:00"]]);

    // Uno a mano no lleva id en el enlace: basta la fecha.
    expect(titled("Basura").path).toBe(`/h/${householdId}/reminders`);
    const byDate = async (status?: string) => (await find(status ? { status } : {})).filter((item) => item.title === "Basura").map((item) => item.id);
    expect(await byDate()).toEqual([trash.id]);
    // Ya lo marcó otra persona: el del aviso está cerrado y el pendiente es otro.
    await mcp.ok(ana.key, "core_complete_reminder", { householdId, reminderId: trash.id });
    expect(await byDate()).toEqual([]);
    expect(await byDate("CLOSED")).toEqual([trash.id]);
  });

  it("RF-NUC-144: una herramienta que no existe es un error del protocolo", async () => {
    const ana = await mcp.household();
    await expect(mcp.callTool(ana.key, "core_no_existe")).rejects.toThrow(/desconocida/);
  });

  it("RF-NUC-148 (límite): 120 peticiones por minuto y CLAVE, entre la API y MCP; después 429 con Retry-After; otra clave de la misma persona sigue", async () => {
    const ana = await mcp.household();
    const row = await integrationDb().selectFrom("core_api_key").select("id").where("userId", "=", ana.userId).executeTakeFirstOrThrow();
    const minute = Math.floor(Date.now() / 60_000) * 60_000;
    // Esta ventana y la siguiente, por si el minuto cambia a mitad de la prueba.
    await integrationDb().insertInto("core_rate_limit").values([0, 60_000].map((offset) => ({ key: `api-key:${row.id}`, windowStart: new Date(minute + offset), count: 119 }))).execute();
    const authorization = `Bearer ${ana.key}`;
    expect((await post({ authorization })).status).toBe(200);
    const limited = await post({ authorization });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await limited.json()).toMatchObject({ code: "RATE_LIMITED" });
    const api = await app.request("/api/v1/me", { headers: { authorization } });
    expect(api.status).toBe(429);
    expect(Number(api.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await post({ authorization: `Bearer ${await mcp.createKey(ana.userId)}` })).status).toBe(200);
  });

  it("RF-NUC-147: cada herramienta registrada del núcleo se ha ejecutado de verdad en este fichero", () => {
    // `core_list_calendar` necesita proveedores de agenda falsos (`calendar.int.test.ts`); `core_search`, `search.int.test.ts`; `core_find_contact`, `mcp-contacts.int.test.ts`; las de imputar gastos, `cost-allocations.int.test.ts`.
    const core = deps.mcpToolNames.filter((name) => name.startsWith("core_") && name !== "core_list_calendar" && name !== "core_search" && name !== "core_find_contact" && !costTools.some((tool) => tool.name === name));
    expect(core.filter((name) => !mcp.succeeded.has(name))).toEqual([]);
  });
});
