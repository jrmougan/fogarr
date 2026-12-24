import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { createAccountHarness, NEW_PASSWORD, ORIGIN, PASSWORD, withFailingNotifications } from "@/core/account/testing";
import { settleLastSeen } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { jsonb } from "@/core/db";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createPasswordReset } from "@/core/users";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { configureMail, createSmtpTransport } from "@/core/mail";
import { deliverPendingEmail } from "@/core/notifications";
import { startFakeSmtp } from "@/core/testing/smtp";
import { createTranslatorFactory } from "@/core/i18n";
import { moduleMessages } from "@/modules/messages";

// Sesiones e historial de seguridad de la cuenta (RF-NUC-14 y RF-NUC-156) y el aviso de una credencial
// reutilizada (RF-NUC-172), contra PostgreSQL real.

const SESSIONS = "/api/v1/me/sessions";
const EVENTS = "/api/v1/me/security-events";
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0";
const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";
const MINUTE = 60_000;

interface EventItem {
  id: string;
  kind: string;
  createdAt: string;
  ip: string | null;
  byAdmin: boolean;
  subject: string | null;
  reason: string | null;
}

describe.skipIf(!integrationDatabaseAvailable())("sesiones e historial de seguridad (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-account-sessions-"));
  const h = createAccountHarness(() => app);
  const db = () => integrationDb();

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_account_sessions");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_PUSH: "off", FOGARR_REGISTRATION: "open", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
  });
  afterAll(async () => {
    await settleLastSeen();
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const sessionsOf = (userId: string) => db().selectFrom("core_session").selectAll().where("userId", "=", userId).orderBy("createdAt").execute();

  describe("sesiones", () => {
    it("RF-NUC-14: enseña mis sesiones sin caducar, la actual primero, con navegador, sistema y última actividad, y nunca el token ni la IP", async () => {
      const ana = await h.createPerson("Ana");
      const phone = await h.openSession(ana.email, { headers: { "user-agent": SAFARI }, ip: "192.0.2.10" });
      await h.openSession(ana.email, { headers: { "user-agent": FIREFOX } });
      const expired = await h.openSession(ana.email);
      await settleLastSeen();
      const rows = await sessionsOf(ana.id);
      await db().updateTable("core_session").set({ expiresAt: new Date(Date.now() - 1000) }).where("id", "=", rows[3]!.id).execute();
      expect((await h.call("GET", "/api/v1/me", undefined, { cookie: expired })).status).toBe(401);

      const reply = await h.as({ cookie: phone }).get(SESSIONS);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json.items).toHaveLength(3);
      expect(reply.json.items[0]).toEqual({ id: rows[1]!.id, browser: "Safari", os: "iOS", createdAt: rows[1]!.createdAt.toISOString(), lastSeenAt: expect.any(String), current: true });
      expect(reply.json.items.slice(1).map((item: { current: boolean }) => item.current)).toEqual([false, false]);
      expect(reply.json.items.map((item: { browser: string | null }) => item.browser)).toContain("Firefox");
      for (const row of rows) expect(reply.text).not.toContain(row.token);
      expect(reply.text).not.toContain("192.0.2.10");
    });

    it("RF-NUC-14 (última actividad): usar la sesión la anota, como mucho cada 5 minutos, sin tocar `updatedAt`", async () => {
      const ana = await h.createPerson("Ana");
      await settleLastSeen();
      const id = (await sessionsOf(ana.id))[0]!.id;
      expect((await h.as(ana).get("/api/v1/me")).status).toBe(200);
      await settleLastSeen();
      const first = (await sessionsOf(ana.id))[0]!;
      expect(first.lastSeenAt).toBeInstanceOf(Date);
      expect((await h.as(ana).get("/api/v1/me")).status).toBe(200);
      await settleLastSeen();
      const second = (await sessionsOf(ana.id))[0]!;
      expect(second.lastSeenAt).toEqual(first.lastSeenAt);
      expect(second.updatedAt).toEqual(first.updatedAt);
      const listed = (await h.as(ana).get(SESSIONS)).json.items[0];
      expect(listed).toMatchObject({ id, lastSeenAt: first.lastSeenAt!.toISOString() });
      // Sin anotar todavía, vale la de apertura.
      await db().updateTable("core_session").set({ lastSeenAt: null }).where("id", "=", id).execute();
      expect((await h.as(ana).get(SESSIONS)).json.items[0].lastSeenAt).toBe(first.createdAt.toISOString());
    });

    it("RF-NUC-14: cerrar otra sesión la deja sin valer desde su siguiente petición y queda en el historial; la ajena y la inexistente son el mismo 404, y la actual, 409 CURRENT_SESSION", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const other = await h.openSession(ana.email);
      const [current, target] = await sessionsOf(ana.id);
      const foreign = (await sessionsOf(eva.id))[0]!;
      const remove = (id: string) => h.as(ana).send("DELETE", `${SESSIONS}/${id}`);

      const misses = [await remove(foreign.id), await remove(createId())];
      for (const miss of misses) expect({ status: miss.status, body: miss.json }).toEqual({ status: 404, body: misses[0]!.json });
      expect((await h.as(eva).get("/api/v1/me")).status).toBe(200);
      const self = await remove(current!.id);
      expect([self.status, self.json.code]).toEqual([409, "CURRENT_SESSION"]);

      expect((await h.call("GET", "/api/v1/me", undefined, { cookie: other })).status).toBe(200);
      const closed = await remove(target!.id);
      expect(closed.status, closed.text).toBe(200);
      expect(closed.json).toEqual({ id: target!.id, revoked: true });
      expect((await h.call("GET", "/api/v1/me", undefined, { cookie: other })).status).toBe(401);
      expect((await h.as(ana).get("/api/v1/me")).status).toBe(200);
      expect((await h.eventsOf(ana.id)).filter((event) => event.kind === "session.revoked")).toHaveLength(1);
      expect((await remove(target!.id)).status).toBe(404);
    });

    it("RF-NUC-14: «cerrar las demás» deja solo la actual y anota cada una; la caducada no cuenta", async () => {
      const ana = await h.createPerson("Ana");
      const others = [await h.openSession(ana.email), await h.openSession(ana.email), await h.openSession(ana.email)];
      const rows = await sessionsOf(ana.id);
      await db().updateTable("core_session").set({ expiresAt: new Date(Date.now() - 1000) }).where("id", "=", rows[3]!.id).execute();
      const reply = await h.as(ana).send("POST", `${SESSIONS}/revoke-others`);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ revoked: 2 });
      for (const cookie of others) expect((await h.call("GET", "/api/v1/me", undefined, { cookie })).status).toBe(401);
      expect((await h.as(ana).get("/api/v1/me")).status).toBe(200);
      expect((await h.eventsOf(ana.id)).filter((event) => event.kind === "session.revoked")).toHaveLength(2);
    });

    it("RF-NUC-14 (carrera): dos sesiones que se cierran la una a la otra a la vez no se bloquean y solo una lo consigue", async () => {
      for (let round = 0; round < 5; round += 1) {
        const ana = await h.createPerson("Ana");
        const second = await h.openSession(ana.email);
        const [first, other] = await sessionsOf(ana.id);
        const replies = await Promise.all([h.as(ana).send("DELETE", `${SESSIONS}/${other!.id}`), h.as({ cookie: second }).send("DELETE", `${SESSIONS}/${first!.id}`)]);
        expect(replies.map((reply) => reply.status).sort()).toEqual([200, 401]);
        expect(await sessionsOf(ana.id)).toHaveLength(1);
      }
    });

    it("RF-NUC-14 y RF-NUC-156 (credencial): ni un dispositivo, ni una clave de API ni quien no ha entrado las ve o las cierra", async () => {
      const ana = await h.createPerson("Ana");
      const { accessToken } = await h.pair(ana);
      const { key } = await h.createKey(ana);
      const id = (await sessionsOf(ana.id))[0]!.id;
      for (const [method, url] of [["GET", SESSIONS], ["POST", `${SESSIONS}/revoke-others`], ["DELETE", `${SESSIONS}/${id}`], ["GET", EVENTS]] as const) {
        for (const bearer of [accessToken, key]) expect((await h.call(method, url, method === "POST" ? {} : undefined, { bearer })).status, `${method} ${url}`).toBe(403);
        expect((await h.call(method, url, method === "POST" ? {} : undefined)).status, `${method} ${url}`).toBe(401);
      }
      expect(await sessionsOf(ana.id)).toHaveLength(1);
    });
  });

  describe("historial", () => {
    const history = async (person: { cookie: string }, query = "") => (await h.as(person).ok("GET", `${EVENTS}${query}`)).json as { items: EventItem[]; nextCursor: string | null };

    it("RF-NUC-156: lo más reciente primero, paginado sin saltos ni repeticiones aunque varios sean del mismo milisegundo; el cursor de otra persona no dice nada", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const instant = new Date(Date.now() - MINUTE);
      const ids = Array.from({ length: 23 }, () => createId());
      await db().insertInto("core_security_event").values(ids.map((id, index) => ({ id, userId: ana.id, kind: "signIn.failed", createdAt: index < 15 ? instant : new Date(instant.getTime() - index) }))).execute();
      const foreign = createId();
      await db().insertInto("core_security_event").values({ id: foreign, userId: eva.id, kind: "signIn.failed", createdAt: instant }).execute();

      const seen: EventItem[] = [];
      let cursor: string | null = null;
      do {
        const page = await history(ana, `?limit=5${cursor === null ? "" : `&cursor=${cursor}`}`);
        expect(page.items.length).toBeLessThanOrEqual(5);
        seen.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor !== null);
      const mine = seen.filter((event) => ids.includes(event.id));
      expect(new Set(mine.map((event) => event.id))).toEqual(new Set(ids));
      expect(new Set(seen.map((event) => event.id)).size).toBe(seen.length);
      const times = seen.map((event) => event.createdAt);
      expect(times).toEqual([...times].sort().reverse());
      expect(await history(ana, `?cursor=${foreign}`)).toEqual({ items: [], nextCursor: null });
    });

    it("RF-NUC-156 (sin datos de terceros): de lo que hizo un administrador se dice qué, pero no quién ni su IP; `detail` nunca sale", async () => {
      const [ana, admin] = [await h.createPerson("Ana"), await h.createPerson("Admin")];
      const { deviceId } = await h.pair(ana, "Móvil de Ana");
      const foreign = await h.pair(admin, "Móvil ajeno");
      const at = (index: number) => new Date(Date.now() + index);
      const rows: Array<[kind: string, detail: Record<string, unknown> | null, extra?: { deviceId: string }]> = [
        ["admin.user.updated", { byUserId: admin.id, email: "tercero@fogarr.test", secreto: "no-debe-salir" }],
        ["admin.user.updated", { byUserId: null }],
        ["admin.settings.updated", { byUserId: ana.id }],
        ["device.revoked", { reason: "ADMIN" }, { deviceId }],
        ["device.revoked", { reason: "PASSWORD_CHANGED" }, { deviceId }],
        ["twoFactor.disabled", { by: "cli" }],
        ["device.revoked", { reason: "motivo inventado" }, { deviceId: foreign.deviceId }],
      ];
      await db().insertInto("core_security_event").values(rows.map(([kind, detail, extra], index) => ({ id: createId(), userId: ana.id, kind, ip: "198.51.100.7", detail: jsonb(detail), createdAt: at(index), ...extra }))).execute();

      const reply = await h.as(ana).ok("GET", `${EVENTS}?limit=7`);
      expect(reply.json.items.reverse().map((event: EventItem) => [event.byAdmin, event.ip, event.subject, event.reason])).toEqual([
        [true, null, null, null],
        [true, null, null, null],
        [false, "198.51.100.7", null, null],
        [true, null, "Móvil de Ana", "ADMIN"],
        [false, "198.51.100.7", "Móvil de Ana", "PASSWORD_CHANGED"],
        [true, null, null, null],
        [false, "198.51.100.7", null, null],
      ]);
      for (const secret of [admin.id, admin.email, "tercero@", "no-debe-salir", "inventado", "Móvil ajeno", "byUserId"]) expect(reply.text).not.toContain(secret);
    });

    it("RF-NUC-156: cambiar y restablecer la contraseña quedan anotados, con el nombre de lo que se revocó", async () => {
      const ana = await h.createPerson("Ana");
      await h.createKey(ana, { name: "Copias" });
      await h.as(ana).ok("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, revokeDevices: true });
      let items = (await history(ana)).items;
      expect(items.find((event) => event.kind === "password.changed")).toMatchObject({ byAdmin: false, ip: expect.any(String) });
      expect(items.find((event) => event.kind === "apiKey.revoked")).toMatchObject({ subject: "Copias", reason: "PASSWORD_CHANGED", byAdmin: false });

      const link = await createPasswordReset(ana.email, { now: new Date() });
      await h.ok("POST", "/api/v1/password-reset", { token: link?.token, password: PASSWORD });
      items = (await history({ cookie: await h.openSession(ana.email) })).items;
      expect(items.filter((event) => event.kind === "password.reset")).toHaveLength(1);
    });
  });

  describe("credencial de dispositivo reutilizada", () => {
    const alertsOf = (userId: string) =>
      db().selectFrom("core_notification as n").innerJoin("core_member as m", "m.id", "n.recipientMemberId").selectAll("n").where("m.userId", "=", userId).where("n.type", "=", "core.account.deviceTokenReused").execute();
    /** Usa el refresco dos veces y saca el primero de la gracia de 60 segundos. */
    async function rotated(person: Awaited<ReturnType<typeof h.createPerson>>, name: string) {
      const device = await h.pair(person, name);
      const next = await h.refresh(device.refreshToken);
      expect(next.status, next.text).toBe(200);
      await db().updateTable("core_device").set({ prevRefreshValidUntil: new Date(Date.now() - MINUTE) }).where("id", "=", device.deviceId).execute();
      return { ...device, next: next.json as { accessToken: string; refreshToken: string } };
    }
    const revokedReason = async (id: string) => (await db().selectFrom("core_device").select("revokedReason").where("id", "=", id).executeTakeFirstOrThrow()).revokedReason;

    it("RF-NUC-172: revocar por reutilización avisa a su dueño una vez, en su hogar personal y sin token ni IP, aunque se presente muchas veces a la vez", async () => {
      const ana = await h.createPerson("Ana");
      const device = await rotated(ana, "Pixel de Ana");
      const replies = await Promise.all(Array.from({ length: 6 }, () => h.refresh(device.refreshToken)));
      expect(replies.map((reply) => reply.status)).toEqual([401, 401, 401, 401, 401, 401]);
      expect(await revokedReason(device.deviceId)).toBe("REUSE_DETECTED");
      const alerts = await alertsOf(ana.id);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ householdId: (await h.personalHousehold(ana)).householdId });
      const text = JSON.stringify(alerts[0]);
      expect(text).toContain("Pixel de Ana");
      for (const secret of [device.refreshToken, device.next.refreshToken]) expect(text).not.toContain(secret);
      // Cualquier IPv4 entera: «10.» a secas sale también en la hora del aviso («…:10.123Z»).
      expect(text).not.toMatch(/\d{1,3}(?:\.\d{1,3}){3}/);
      const inbox = await h.as(ana).get(`/api/v1/households/${alerts[0]!.householdId}/notifications`);
      expect(inbox.text).toContain("Pixel de Ana");
    });

    it("RF-NUC-172: con correo configurado sale además por correo, sin token ni IP; y si el correo falla, la bandeja y la revocación no cambian", async () => {
      const smtp = await startFakeSmtp();
      try {
        configureMail({
          transport: createSmtpTransport({ host: "127.0.0.1", port: smtp.port, tls: "off", auth: null, from: { name: "fogarr", address: "fogarr@fogarr.test" } }),
          publicUrl: ORIGIN,
          translator: await createTranslatorFactory(moduleMessages),
        });
        const ana = await h.createPerson("Ana");
        const device = await rotated(ana, "Pixel de Ana");
        await h.refresh(device.refreshToken);
        smtp.reply = (command) => (command === "CONNECT" ? "421 ahora no" : null);
        expect((await deliverPendingEmail({ now: new Date() })).mails).toBe(0);
        expect(await revokedReason(device.deviceId)).toBe("REUSE_DETECTED");
        expect(await alertsOf(ana.id)).toHaveLength(1);

        smtp.reply = () => null;
        expect((await deliverPendingEmail({ now: new Date(Date.now() + 3 * MINUTE) })).mails).toBe(1);
        expect(smtp.mails).toHaveLength(1);
        expect(smtp.mails[0]?.text).toContain("Pixel de Ana");
        expect(smtp.mails[0]?.text).toContain(`${ORIGIN}/account/security`);
        for (const secret of [device.refreshToken, device.next.refreshToken]) expect(smtp.mails[0]?.text).not.toContain(secret);
        expect(smtp.mails[0]?.text).not.toMatch(/\d{1,3}(?:\.\d{1,3}){3}/);
      } finally {
        configureMail({});
        await smtp.close();
      }
    });

    it("RF-NUC-172 (sin aviso posible): sin hogar personal, o si el aviso falla, el dispositivo queda revocado igual", async () => {
      const ana = await h.createPerson("Ana");
      const orphan = await rotated(ana, "Sin hogar");
      const personal = await h.personalHousehold(ana);
      await db().updateTable("core_member").set({ status: "LEFT" }).where("id", "=", personal.memberId).execute();
      expect((await h.refresh(orphan.refreshToken)).status).toBe(401);
      expect(await revokedReason(orphan.deviceId)).toBe("REUSE_DETECTED");
      expect(await alertsOf(ana.id)).toHaveLength(0);

      await db().updateTable("core_member").set({ status: "ACTIVE" }).where("id", "=", personal.memberId).execute();
      const broken = await rotated(ana, "Aviso roto");
      await withFailingNotifications(async () => {
        expect((await h.refresh(broken.refreshToken)).status).toBe(401);
      });
      expect(await revokedReason(broken.deviceId)).toBe("REUSE_DETECTED");
      expect((await h.eventsOf(ana.id)).filter((event) => event.deviceId === broken.deviceId && event.kind.startsWith("device.")).map((event) => event.kind)).toContain("device.reuseDetected");
    });
  });
});
