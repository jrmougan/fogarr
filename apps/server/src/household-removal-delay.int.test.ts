import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { tenantDb } from "@/core/db";
import { dispatchPendingEvents } from "@/core/events";
import { runExports } from "@/core/export";
import { REMOVAL_DELAY_MS, removeDueHouseholds } from "@/core/household-removal";
import { forEachCoreHousehold, forEachHousehold } from "@/core/jobs";
import { configurePush, deliverPendingPush } from "@/core/notifications";
import { reminderPauses } from "@/core/reminders";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, waitForLockWaiters } from "@/core/testing/integration";
import { H, PASSWORD, startHouseholdServer, type HouseholdServer, type Person } from "./household.harness";

// RF-NUC-28: lo que pasa durante los 7 días entre pedir el borrado de un hogar y borrarlo.

const DAY = 86_400_000;
const signal = new AbortController().signal;
const REMOVALS = "/api/v1/household-removals";

describe.skipIf(!integrationDatabaseAvailable())("hogar a la espera de borrarse (HTTP y PostgreSQL)", () => {
  let server: HouseholdServer;
  let olga: Person;
  let adela: Person;
  let mario: Person;
  let id: string;

  const db = () => integrationDb();
  const remove = async (user = olga, target = id) => {
    const reply = await user.send("DELETE", H(target), { confirmName: "Casa", password: PASSWORD });
    expect(reply.status, reply.text).toBe(200);
    return reply;
  };
  const restore = (user: Person, target = id) => user.send("POST", `${REMOVALS}/${target}/restore`);
  const waiting = async (user: Person) => ((await user.send("GET", REMOVALS)).json["items"] as { id: string }[]).map((item) => item.id);
  const listed = async (user: Person) => ((await user.send("GET", "/api/v1/households")).json["items"] as { id: string }[]).map((item) => item.id);
  const household = () => db().selectFrom("core_household").selectAll().where("id", "=", id).executeTakeFirst();
  const visited = async () => {
    const seen: string[] = [];
    const options = { now: new Date(), statuses: ["ACTIVE", "SETTLING", "ARCHIVED"] as const };
    await forEachHousehold("expenses", options, async ({ householdId }) => void seen.push(householdId));
    await forEachCoreHousehold("prueba", options, async ({ householdId }) => void seen.push(householdId));
    return seen.filter((item) => item === id).length;
  };

  beforeAll(async () => {
    server = await startHouseholdServer("fogarr_hh_delay");
    [olga, adela, mario] = [await server.person("Olga"), await server.person("Adela"), await server.person("Mario")];
  });
  afterAll(async () => {
    configurePush({});
    await server?.stop();
  });
  beforeEach(async () => {
    await server.forgetRateLimits();
    await db().deleteFrom("core_notification").execute();
    await db().deleteFrom("core_event_outbox").execute();
    await db().deleteFrom("core_household").where("removalDueAt", "is not", null).execute();
    id = await server.household(olga, "Casa");
    await server.join(id, adela, "ADMIN");
    await server.join(id, mario, "MEMBER");
  });

  it("RF-NUC-28 (plazo): nadie lo ve ni entra; solo su propietaria lo ve a la espera, y solo con sesión web", async () => {
    const key = String((await olga.send("POST", "/api/v1/me/api-keys", { name: "Guion" })).json["key"]);
    const authorization = `Bearer ${key}`;
    expect((await adela.send("POST", "/api/v1/me/api-keys", { name: "Suya", householdId: id })).status).toBe(201);
    expect(await visited()).toBe(2);
    const { json } = await remove();

    for (const user of [olga, adela, mario]) {
      expect(await listed(user)).not.toContain(id);
      expect(JSON.stringify((await user.send("GET", "/api/v1/me")).json)).not.toContain(id);
      for (const rest of ["", "/members", "/notifications", "/search?q=ca", "/activity", "/lists/lists", "/expenses/expenses"]) expect((await user.send("GET", H(id, rest))).status, rest).toBe(404);
      expect((await user.send("POST", H(id, "/lists/lists"), { name: "Compra" })).status).toBe(404);
    }
    const own = await olga.send("GET", REMOVALS);
    expect(own.json).toEqual({ items: [{ id, name: "Casa", icon: null, dueAt: json["dueAt"] }], nextCursor: null });
    for (const user of [adela, mario]) expect(await waiting(user)).toEqual([]);

    // Ni con una clave de la propietaria: ni verlo ni recuperarlo.
    expect((await server.call("GET", H(id), undefined, { authorization })).status).toBe(404);
    expect(JSON.stringify((await server.call("GET", "/api/v1/households", undefined, { authorization })).json)).not.toContain(id);
    expect((await server.call("GET", REMOVALS, undefined, { authorization })).status).toBe(403);
    expect((await server.call("POST", `${REMOVALS}/${id}/restore`, {}, { authorization })).status).toBe(403);
    expect((await server.call("GET", REMOVALS)).status).toBe(401);
    expect((await olga.send("POST", "/api/v1/me/api-keys", { name: "Nueva", householdId: id })).status).toBe(404);
    expect(await visited()).toBe(0);
    // Quien tiene una clave limitada a él puede revocarla, pero ya no ve cómo se llama.
    const keys = (await adela.send("GET", "/api/v1/me/api-keys")).json["items"] as { household: unknown }[];
    expect(keys.map((item) => item.household)).toEqual([{ id, name: "" }]);
    // No cambia de estado: ningún cliente publicado recibe uno que no conoce.
    expect(await household()).toMatchObject({ status: "ACTIVE", archivedAt: null });
  });

  it("RF-NUC-28 (recuperar): vuelve como estaba, avisa a los demás y las invitaciones no reviven", async () => {
    const expense = await olga.send("POST", H(id, "/expenses/expenses"), { description: "Compra", amountCents: 1001 });
    expect(expense.status, expense.text).toBe(201);
    const invite = String((await olga.send("POST", H(id, "/invites"), { role: "MEMBER" })).json["token"]);
    const preview = () => server.call("GET", `/api/v1/invites/${invite}/preview`);
    const before = await preview();
    const balances = (await mario.send("GET", H(id, "/expenses/balances"))).json;
    const scoped = String((await adela.send("POST", "/api/v1/me/api-keys", { name: "Guion", householdId: id })).json["key"]);
    await remove();
    if (before.status === 200) expect((await preview()).status).toBe(404);
    expect((await mario.send("POST", `/api/v1/invites/${invite}/claim`)).status).toBe(404);

    // Nadie más que la propietaria.
    for (const user of [adela, mario]) expect((await restore(user)).status).toBe(404);
    expect((await restore(olga, "no-existe")).status).toBe(404);
    const done = await restore(olga);
    expect([done.status, done.json]).toEqual([200, { id, restored: true }]);
    expect((await restore(olga)).status, "ya está recuperado").toBe(404);

    expect(await listed(mario)).toContain(id);
    expect((await mario.send("GET", H(id, "/expenses/balances"))).json).toEqual(balances);
    expect((await server.call("GET", H(id), undefined, { authorization: `Bearer ${scoped}` })).status).toBe(200);
    expect((await db().selectFrom("core_household_invite").select("revokedAt").where("householdId", "=", id).execute()).every((row) => row.revokedAt !== null)).toBe(true);
    expect(await household()).toMatchObject({ removalRequestedAt: null, removalDueAt: null, removalRequestedByUserId: null });
    const titles = async (user: Person) => ((await user.send("GET", H(user.personal, "/notifications"))).json["items"] as { title: string }[]).map((item) => item.title).sort();
    for (const user of [adela, mario]) expect(await titles(user)).toEqual(["Se ha recuperado el hogar «Casa»", "Se va a borrar el hogar «Casa»"]);
    expect(await titles(olga)).toEqual([]);
    expect((await db().selectFrom("core_security_event").select("kind").where("userId", "=", olga.id).where("kind", "=", "household.restored").execute()).length).toBeGreaterThan(0);
    // El trabajo ya no lo toca.
    expect(await removeDueHouseholds({ now: new Date(Date.now() + 30 * DAY) })).toEqual({ removed: 0, failed: 0 });
  });

  it("RF-NUC-28 (recuperar): lo que vencía entretanto se trata como al reabrir un hogar archivado; uno archivado vuelve archivado", async () => {
    await remove();
    const requestedAt = new Date(Date.now() - 3 * DAY);
    await db().updateTable("core_household").set({ removalRequestedAt: requestedAt }).where("id", "=", id).execute();
    const reminder = createId();
    await db()
      .insertInto("core_reminder")
      .values({ id: reminder, householdId: id, kind: "core.manual", title: "Basura", dueDate: new Date(Date.now() - DAY).toISOString().slice(0, 10), leadTimes: [], noticedUntil: requestedAt, updatedAt: requestedAt } as never)
      .execute();
    expect((await restore(olga)).status).toBe(200);
    const pauses = await reminderPauses(tenantDb(db(), id), "expenses");
    expect(pauses.at(-1)?.from.toISOString()).toBe(requestedAt.toISOString());
    const row = await db().selectFrom("core_reminder").select(["status", "noticedUntil"]).where("id", "=", reminder).executeTakeFirstOrThrow();
    // Sigue pendiente, sin avisos atrasados.
    expect(row.status).toBe("PENDING");
    expect(row.noticedUntil.getTime()).toBeGreaterThan(Date.now() - 60_000);

    expect((await olga.send("POST", H(id, "/status"), { status: "ARCHIVED" })).status).toBe(200);
    const archived = await household();
    await remove();
    expect((await restore(olga)).status).toBe(200);
    expect(await household()).toMatchObject({ status: "ARCHIVED", archivedAt: archived?.archivedAt, lastReopenedAt: archived?.lastReopenedAt });
  });

  it("RF-NUC-28 (varios propietarios): lo recupera cualquiera de ellos, aunque lo pidiera otro y aunque el plazo haya vencido sin que se haya borrado", async () => {
    await db().updateTable("core_member").set({ role: "OWNER" }).where("householdId", "=", id).where("userId", "=", adela.id).execute();
    await remove();
    expect(await waiting(adela)).toEqual([id]);
    await db().updateTable("core_household").set({ removalRequestedAt: new Date(Date.now() - 9 * DAY), removalDueAt: new Date(Date.now() - 2 * DAY) }).where("id", "=", id).execute();
    expect((await restore(adela)).status).toBe(200);
    expect(await listed(olga)).toContain(id);
  });

  it("RF-NUC-28 (carreras): si se recupera justo antes de que el trabajo lo borre, no se borra; y al revés, 404", async () => {
    await remove();
    const now = new Date(Date.now() + REMOVAL_DELAY_MS + 1000);
    const held = await holdInTransaction((trx) => trx.updateTable("core_household").set({ removalRequestedAt: null, removalDueAt: null, removalRequestedByUserId: null }).where("id", "=", id).execute());
    const job = removeDueHouseholds({ now });
    await waitForLockWaiters(1);
    await held.release();
    expect(await job).toEqual({ removed: 0, failed: 0 });
    expect(await listed(olga)).toContain(id);

    await remove();
    expect((await removeDueHouseholds({ now })).removed).toBe(1);
    expect((await restore(olga)).status).toBe(404);
  });

  it("RF-NUC-28 (escritura en vuelo): lo que esperaba el turno cuando se cierra responde 404", async () => {
    const held = await holdInTransaction((trx) => trx.updateTable("core_household").set({ removalRequestedAt: new Date(), removalDueAt: new Date(Date.now() + REMOVAL_DELAY_MS) }).where("id", "=", id).execute());
    const pending = olga.send("POST", H(id, "/members"), { displayName: "Peque" });
    await waitForLockWaiters(1);
    await held.release();
    expect((await pending).status).toBe(404);
  });

  it("RF-NUC-28 (trabajos en marcha): uno que ya había empezado no visita el hogar que se cierra antes de su turno", async () => {
    const other = await server.household(olga, "Otra");
    const [first, second] = [id, other].sort() as [string, string];
    const seen: string[] = [];
    await forEachHousehold("expenses", { now: new Date() }, async ({ householdId }) => {
      seen.push(householdId);
      if (householdId === first) await db().updateTable("core_household").set({ removalRequestedAt: new Date(), removalDueAt: new Date(Date.now() + DAY) }).where("id", "=", second).execute();
    });
    expect(seen).toContain(first);
    expect(seen).not.toContain(second);
  });

  it("RF-NUC-28 (eventos): lo que faltaba por entregar espera y se entrega si se recupera", async () => {
    await db().insertInto("core_event_outbox").values({ id: createId(), householdId: id, event: "core.member.left", consumer: "lists", payload: JSON.stringify({ memberId: "nadie", reason: "LEFT" }) as never, actorKind: "system", occurredAt: new Date(), createdAt: new Date() }).execute();
    const pending = async () => (await db().selectFrom("core_event_outbox").select("id").where("householdId", "=", id).execute()).length;
    const count = await pending();
    expect(count).toBeGreaterThan(0);
    await remove();
    expect((await dispatchPendingEvents()).dispatched).toBe(0);
    expect(await pending()).toBe(count);
    // Y las de una entrega que ya estaba en la cola vuelven a la tabla.
    const job = server.deps.jobs.jobs.find((item) => item.name === "event.core.member.left.lists");
    const run = await job?.handler();
    await run?.({ deliveryId: "en-cola", householdId: id, event: "core.member.left", payload: { memberId: "nadie", reason: "LEFT" }, actorKind: "system", actorMemberId: null, occurredAt: new Date().toISOString() }, { now: new Date(), signal } as never);
    expect(await pending()).toBe(count + 1);
  });

  it("RF-NUC-28 (push): un aviso que estaba por enviar no sale mientras está cerrado; el del borrado, sí", async () => {
    const device = createId();
    await db()
      .insertInto("core_device")
      .values({ id: device, userId: mario.id, name: "Móvil", platform: "ANDROID", appVersion: "1.0.0", apiRevision: 47, pushProvider: "EXPO", pushToken: "ExponentPushToken[prueba]", accessTokenHash: createId(), accessTokenExpiresAt: new Date(Date.now() + DAY), refreshTokenHash: createId(), updatedAt: new Date() } as never)
      .execute();
    const sent: unknown[] = [];
    configurePush({
      mode: "expo",
      content: "generic",
      translator: () => (messageKey: string) => messageKey,
      defaultLocale: "es",
      enqueue: async () => "id",
      kickDelaysMs: [],
      provider: {
        batchSize: 100,
        receiptsBatchSize: 100,
        send: async (messages: unknown[]) => (sent.push(...messages), messages.map(() => ({ ok: true, id: createId() }))),
        receipts: async () => new Map(),
      },
    } as never);
    try {
      const member = await server.memberOf(id, mario);
      const inside = createId();
      await db().insertInto("core_notification").values({ id: inside, householdId: id, recipientMemberId: member?.id ?? "", type: "core.member.joined", titleKey: "core.notifications.memberJoined.title", bodyKey: "core.notifications.memberJoined.body", params: "{}" as never, pushStatus: "PENDING", createdAt: new Date() }).execute();
      await remove();
      await deliverPendingPush({ now: new Date() } as never);
      const status = async () => (await db().selectFrom("core_notification").select(["id", "pushStatus"]).execute()).map((row) => [row.id === inside, row.pushStatus]);
      expect(sent).toHaveLength(1);
      expect(await status()).toEqual(expect.arrayContaining([[true, "PENDING"]]));
    } finally {
      configurePush({});
      await db().deleteFrom("core_device").where("id", "=", device).execute();
    }
  });

  it("RF-NUC-28 (exportación): la lista no se puede descargar y la pedida espera; si se recupera, se termina", async () => {
    expect((await olga.send("POST", H(id, "/exports"))).status).toBe(202);
    await remove();
    expect(await runExports({ now: new Date(), signal })).toBe(false);
    const status = async () => (await db().selectFrom("core_household_export").select("status").where("householdId", "=", id).executeTakeFirst())?.status;
    expect(await status()).toBe("PENDING");
    expect((await restore(olga)).status).toBe(200);
    await runExports({ now: new Date(), signal });
    expect(await status()).toBe("READY");
    const ready = await db().selectFrom("core_household_export").select("id").where("householdId", "=", id).executeTakeFirstOrThrow();
    expect((await olga.send("GET", H(id, `/exports/${ready.id}/download`))).status).toBe(200);
    await remove();
    expect((await olga.send("GET", H(id, `/exports/${ready.id}/download`))).status).toBe(404);
  });

  it("RF-NUC-17 y RF-NUC-28: borrar la cuenta con un hogar propio a la espera no se bloquea; el hogar se borra en su fecha", async () => {
    const sola = await server.person("Sola");
    id = await server.household(sola, "Casa");
    await server.join(id, mario, "MEMBER");
    await remove(sola);
    const check = (await sola.send("GET", "/api/v1/me/removal-check")).json;
    expect(check).toMatchObject({ blockers: [], sharedHouseholds: [], pendingRemovals: [{ id, name: "Casa", recoverable: false }] });
    const files = path.join(server.dataDir, "attachments", id);
    mkdirSync(files, { recursive: true });
    writeFileSync(path.join(files, "a.webp"), "x");
    const gone = await sola.send("DELETE", "/api/v1/me", { password: PASSWORD, memberName: "keep" });
    expect(gone.status, gone.text).toBe(200);
    expect(await household()).toMatchObject({ removalRequestedByUserId: null, createdByUserId: null });
    expect((await household())?.removalDueAt).not.toBeNull();
    expect(await waiting(mario)).toEqual([]);
    expect((await removeDueHouseholds({ now: new Date(Date.now() + REMOVAL_DELAY_MS + 1000) })).removed).toBe(1);
    expect(await household()).toBeUndefined();
  });
});
