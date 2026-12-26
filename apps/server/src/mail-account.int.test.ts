import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { hashPassword } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { logger } from "@/core/kernel";
import { configureMail, MailError, mailSettings, type MailSettings } from "@/core/mail";
import { consumeRateLimit, INVITE_MAIL_RULE } from "@/core/rate-limit";
import { integrationDatabaseAvailable, integrationDb, jobStates, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { holdAccounts, queuedJobRows } from "@/core/testing/password-reset";
import { startFakeSmtp, type FakeSmtp, type ReceivedMail } from "@/core/testing/smtp";
import { createPasswordReset, passwordResetMailJob, settlePasswordResetRequests } from "@/core/users";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Correos de la cuenta, de las invitaciones y de la administración, por HTTP contra el arranque de
// verdad y un servidor SMTP falso y local (docs/cambios/2026-12-20-correo-y-preferencias.md).

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const NEW_PASSWORD = "otra-contraseña-distinta";
const SESSION = "__Secure-fogarr_session";
const HOUR = 60 * 60_000;

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
}
interface CallOptions {
  cookie?: string;
  ip?: string;
}
interface User {
  id: string;
  name: string;
  email: string;
  cookie: string;
}

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

describe.skipIf(!integrationDatabaseAvailable())("correo de la cuenta, las invitaciones y la administración (PostgreSQL y SMTP falso)", () => {
  let database: FreshDatabase;
  let smtp: FakeSmtp;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let real: MailSettings;
  let passwordHash = "";
  let ana: User;
  let casa = "";
  let anaMember = "";
  let counter = 0;
  /** Lo que se ha encolado, sin cola: cada prueba decide cuándo se ejecuta. */
  let queued: Array<{ name: string; payload: Record<string, unknown> }> = [];

  const db = () => integrationDb();
  const freshIp = () => {
    counter += 1;
    return `10.7.${Math.floor(counter / 250)}.${counter % 250}`;
  };

  async function call(method: string, path: string, body?: unknown, options: CallOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": options.ip ?? freshIp(), origin: ORIGIN };
    if (options.cookie) headers["cookie"] = options.cookie;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers };
  }
  const signIn = (email: string, password = PASSWORD) => call("POST", "/api/auth/sign-in/email", { email, password });
  async function openSession(email: string): Promise<string> {
    const response = await signIn(email);
    expect(response.status).toBe(200);
    return response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`))?.split(";")[0] ?? "";
  }

  async function insertUser(name: string, account: "password" | "sso" | "none" = "password"): Promise<Omit<User, "cookie">> {
    const id = createId();
    counter += 1;
    const email = `${name.toLowerCase()}-${counter}@correo.test`;
    await db().insertInto("core_user").values({ id, name, email, locale: "es" }).execute();
    if (account !== "none") {
      const values = account === "password" ? { accountId: id, providerId: "credential", password: passwordHash } : { accountId: `https://id.test#${id}`, providerId: "oidc", password: null };
      await db().insertInto("core_account").values({ id: createId(), userId: id, ...values }).execute();
    }
    return { id, name, email };
  }
  async function createUser(name: string): Promise<User> {
    const user = await insertUser(name);
    return { ...user, cookie: await openSession(user.email) };
  }
  const mailsTo = (email: string) => smtp.mails.filter((mail) => mail.to.includes(email));
  const onlyMail = (email: string): ReceivedMail => {
    const mails = mailsTo(email);
    expect(mails).toHaveLength(1);
    return mails[0] as ReceivedMail;
  };
  async function captureLogs(run: () => Promise<unknown>): Promise<string> {
    const lines: string[] = [];
    const spies = (["debug", "info", "warn", "error"] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => void lines.push(JSON.stringify(args, (_key, value: unknown) => (value instanceof Error ? { message: value.message, stack: value.stack } : value)))),
    );
    try {
      await run();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    return lines.join("\n");
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_mail_account");
    smtp = await startFakeSmtp();
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_INSTANCE_NAME: "Casa grande",
        FOGARR_SMTP_URL: `smtp://usuario:clave-smtp-reconocible@127.0.0.1:${smtp.port}`,
        FOGARR_SMTP_TLS: "off",
        FOGARR_MAIL_FROM: "fogarr <fogarr@correo.test>",
      }),
    );
    app = createApp(deps);
    real = { ...mailSettings() };
    passwordHash = await hashPassword(PASSWORD);
    const setup = await call("POST", "/api/v1/setup", { name: "Ana", email: "ana@correo.test", password: PASSWORD, household: { name: "Casa A", timezone: "Europe/Madrid", currency: "EUR", locale: "es" } });
    expect(setup.status, setup.text).toBe(201);
    casa = String(setup.json?.["householdId"]);
    ana = { id: String(setup.json?.["userId"]), name: "Ana", email: "ana@correo.test", cookie: await openSession("ana@correo.test") };
    anaMember = (await db().selectFrom("core_member").select("id").where("householdId", "=", casa).executeTakeFirstOrThrow()).id;
  });

  beforeEach(async () => {
    smtp.mails.length = 0;
    smtp.reply = () => null;
    queued = [];
    configureMail({ ...real, enqueue: async (name, payload) => (queued.push({ name, payload }), "trabajo") });
    await db().deleteFrom("core_rate_limit").execute();
  });
  afterEach(() => settlePasswordResetRequests());

  afterAll(async () => {
    await deps?.jobs.stop();
    configureMail({});
    await smtp?.close();
    await database?.drop();
  });

  // ------------------------------------------------------------------ «He olvidado la contraseña»

  describe("he olvidado la contraseña", () => {
    const request = (email: string, options: CallOptions = {}) => call("POST", "/api/v1/password-reset/request", { email }, options);
    const complete = (token: string, password = NEW_PASSWORD) => call("POST", "/api/v1/password-reset", { token, password });
    const runJob = async (payload: unknown, now = new Date()) => (await passwordResetMailJob.handler())(payload, { id: "1", attempt: 1, signal: new AbortController().signal, now });
    /** Pide el enlace y ejecuta lo que haya encolado. */
    const requestAndSend = async (email: string) => {
      expect((await request(email)).status).toBe(202);
      await settlePasswordResetRequests();
      for (const { payload } of queued.splice(0)) await runJob(payload);
    };
    const tokenIn = (mail: ReceivedMail) => {
      const token = /https:\/\/fogarr\.test\/reset-password#token=([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1];
      if (!token) throw new Error("el correo no lleva el enlace");
      return token;
    };
    const linksOf = (userId: string) => db().selectFrom("core_verification").selectAll().where("value", "=", userId).execute();

    it("RF-NUC-13 (olvido): el enlace llega a la dirección guardada, vale una vez y cierra las sesiones; el token solo existe en el correo", async () => {
      const berta = await createUser("Berta");
      const logs = await captureLogs(() => requestAndSend(berta.email.toUpperCase()));
      const mail = onlyMail(berta.email);
      expect(mail.headers.get("subject")).toBe("Cambiar tu contraseña de Casa grande");
      const token = tokenIn(mail);
      expect(mail.html).toContain(`#token=${token}`);
      const rows = await linksOf(berta.id);
      expect(rows.map((row) => row.identifier)).toEqual([`password-reset:${sha256(token)}`]);
      expect((rows[0]?.expiresAt.getTime() ?? 0) - (rows[0]?.createdAt.getTime() ?? 0)).toBe(HOUR);
      for (const secret of [token, sha256(token), berta.email, "Berta"]) expect(logs).not.toContain(secret);

      expect((await complete(token)).status).toBe(200);
      expect((await call("GET", "/api/v1/me", undefined, { cookie: berta.cookie })).status).toBe(401);
      expect((await complete(token)).json).toMatchObject({ code: "RESET_LINK_INVALID" });
      expect((await signIn(berta.email, NEW_PASSWORD)).status).toBe(200);
    });

    it("RF-NUC-13 (olvido, sin enumeración): exista o no la cuenta, esté desactivada o entre solo por SSO, la respuesta es la misma; solo recibe correo quien puede fijar una contraseña", async () => {
      const [active, disabled, sso, fresh] = [await insertUser("Activa"), await insertUser("Desactivada"), await insertUser("Externa", "sso"), await insertUser("Nueva", "none")];
      await db().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", disabled.id).execute();
      const replies: Reply[] = [];
      for (const email of [active.email, disabled.email, sso.email, fresh.email, "nadie@correo.test"]) replies.push(await request(email));
      await settlePasswordResetRequests();
      const shape = (reply: Reply) => [reply.status, reply.text, [...reply.headers.keys()].sort()];
      for (const reply of replies) expect(shape(reply)).toEqual([202, '{"accepted":true}', [...(replies[0] as Reply).headers.keys()].sort()]);
      for (const { payload } of queued.splice(0)) await runJob(payload);
      expect(smtp.mails.flatMap((mail) => mail.to).sort()).toEqual([active.email, fresh.email].sort());
      expect(await linksOf(sso.id)).toEqual([]);
      expect(await linksOf(disabled.id)).toEqual([]);
    });

    it("RF-NUC-13 (olvido, sin enumeración): responde sin esperar a ninguna consulta de cuentas", async () => {
      const lock = await holdAccounts();
      try {
        expect((await request(ana.email)).status).toBe(202);
        expect((await request("nadie@correo.test")).status).toBe(202);
        expect(queued).toEqual([]);
      } finally {
        await lock.release();
      }
      await settlePasswordResetRequests();
      expect(queued).toHaveLength(1);
    });

    it("RF-NUC-13 (olvido, límites): 5 por IP, después 429; 3 por cuenta y hora, y al superarlo la respuesta no cambia pero no se envía nada", async () => {
      const ip = freshIp();
      for (let index = 0; index < 5; index += 1) expect((await request(`nadie-${index}@correo.test`, { ip })).status).toBe(202);
      const blocked = await request(ana.email, { ip });
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);

      const carla = await insertUser("Carla");
      const replies: Reply[] = [];
      for (let index = 0; index < 5; index += 1) replies.push(await request(carla.email));
      await settlePasswordResetRequests();
      expect(new Set(replies.map((reply) => `${reply.status} ${reply.text}`)).size).toBe(1);
      expect(queued).toHaveLength(3);
      // Y cuenta igual para una dirección sin cuenta. La clave no lleva la dirección.
      for (let index = 0; index < 5; index += 1) await request("fantasma@correo.test");
      await settlePasswordResetRequests();
      const keys = await db().selectFrom("core_rate_limit").select(["key", "count"]).where("key", "like", "password-reset-account:%").execute();
      const countOf = (email: string) => keys.filter((row) => row.key.endsWith(sha256(email))).reduce((sum, row) => sum + row.count, 0);
      expect(countOf("fantasma@correo.test")).toBe(countOf(carla.email));
      expect(JSON.stringify(keys)).not.toContain("@");
    });

    it("RF-NUC-13 (olvido, enlace anterior): pedirlo no anula el que dio un administrador; al usar uno dejan de valer los dos", async () => {
      const dora = await insertUser("Dora");
      const previous = await createPasswordReset(dora.email, { now: new Date(Date.now() - 1000) });
      expect((await request(dora.email)).status).toBe(202);
      await settlePasswordResetRequests();
      expect(await linksOf(dora.id)).toHaveLength(1);

      smtp.reply = (command) => (command === "MESSAGE" ? "451 ahora no" : null);
      await expect(runJob(queued[0]?.payload)).rejects.toThrow();
      expect((await linksOf(dora.id)).map((row) => row.identifier)).toEqual([`password-reset:${sha256(previous?.token ?? "")}`]);

      smtp.reply = () => null;
      await runJob(queued[0]?.payload);
      expect(await linksOf(dora.id)).toHaveLength(2);
      expect((await complete(previous?.token ?? "")).status).toBe(200);
      expect((await complete(tokenIn(onlyMail(dora.email)))).status).toBe(403);
    });

    it("RF-NUC-13 (olvido, reintento): el enlace de un envío fallido no vale y el reintento manda otro; un rechazo definitivo no se reintenta", async () => {
      const elsa = await insertUser("Elsa");
      await request(elsa.email);
      await settlePasswordResetRequests();
      const payload = queued[0]?.payload;
      let refused = "";
      smtp.reply = (command) => (command === "MESSAGE" ? "451 ahora no" : null);
      const send = vi.fn(real.transport?.send);
      configureMail({ ...mailSettings(), transport: { send: (mail, options) => ((refused ||= /#token=([\w-]+)/.exec(mail.text)?.[1] ?? ""), send(mail, options)) } });
      const logs = await captureLogs(() => expect(runJob(payload)).rejects.toThrow("REJECTED"));
      expect(refused).toHaveLength(43);
      expect(logs).not.toContain(refused);
      expect(logs).not.toContain(elsa.email);
      expect((await complete(refused)).status).toBe(403);

      smtp.reply = (command) => (command.startsWith("RCPT") ? "550 no existe" : null);
      await runJob(payload);
      expect(await linksOf(elsa.id)).toEqual([]);

      smtp.reply = () => null;
      await runJob(payload);
      const token = tokenIn(onlyMail(elsa.email));
      expect(token).not.toBe(refused);
      expect((await complete(token)).status).toBe(200);
    });

    it("RF-NUC-13 (olvido, servidor lento): si el correo puede haber salido, su enlace sigue valiendo y no se manda otro", async () => {
      const gala = await insertUser("Gala");
      await request(gala.email);
      await settlePasswordResetRequests();
      let token = "";
      configureMail({
        ...mailSettings(),
        transport: {
          send: async (mail) => {
            token = /#token=([\w-]+)/.exec(mail.text)?.[1] ?? "";
            throw new MailError("TIMEOUT", true, true);
          },
        },
      });
      await runJob(queued[0]?.payload);
      expect((await complete(token)).status).toBe(200);
    });

    it("RF-NUC-13 (olvido, tarde): una petición de hace más de una hora, o de una cuenta desactivada entretanto, no envía nada", async () => {
      const fina = await insertUser("Fina");
      const payload = { userId: fina.id, requestedAt: new Date().toISOString() };
      await runJob(payload, new Date(Date.now() + HOUR + 1000));
      await db().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", fina.id).execute();
      await runJob(payload);
      await runJob({ userId: fina.id });
      expect(smtp.connections).toBeGreaterThan(0);
      expect(mailsTo(fina.email)).toEqual([]);
      expect(await linksOf(fina.id)).toEqual([]);
    });

    it("RF-NUC-13 (olvido, cola de verdad): el trabajo sale por pg-boss y en la cola no hay ni el token ni la dirección", async () => {
      const gala = await insertUser("Gala");
      configureMail(real);
      await deps.jobs.start();
      try {
        await request(gala.email);
        await settlePasswordResetRequests();
        await vi.waitFor(async () => expect(await jobStates("core.mail.passwordReset")).toEqual(["completed"]), { timeout: 20_000, interval: 100 });
      } finally {
        await deps.jobs.stop();
      }
      const token = tokenIn(onlyMail(gala.email));
      const rows = await queuedJobRows("core.mail.passwordReset");
      expect(rows).toHaveLength(1);
      for (const secret of [token, sha256(token), gala.email]) expect(rows[0]).not.toContain(secret);
    });

    it("RF-NUC-13 (olvido, un fallo en segundo plano): no cambia la respuesta ni impide la petición siguiente, y se registra sin la dirección", async () => {
      const hugo = await insertUser("Hugo");
      const working = mailSettings();
      const logs = await captureLogs(async () => {
        configureMail({ ...working, enqueue: async () => Promise.reject(new Error("cola rota")) });
        expect((await request(hugo.email)).status).toBe(202);
        await settlePasswordResetRequests();
      });
      expect(logs).toContain("cola rota");
      expect(logs).not.toContain(hugo.email);
      configureMail(working);
      await requestAndSend(hugo.email);
      onlyMail(hugo.email);
    });

    it("RF-NUC-13, RF-NUC-92 (sin SMTP): 403 `FEATURE_DISABLED`, exista o no la cuenta", async () => {
      configureMail({});
      for (const email of [ana.email, "nadie@correo.test"]) expect((await request(email)).json).toMatchObject({ code: "FEATURE_DISABLED" });
      expect((await request(ana.email)).status).toBe(403);
    });
  });

  // ------------------------------------------------------------------ Invitaciones

  describe("enviar la invitación", () => {
    const expiresAt = () => new Date(Date.now() + 7 * 24 * HOUR).toISOString();
    const invite = (body: Record<string, unknown> = {}, user = ana, householdId = casa) => call("POST", `/api/v1/households/${householdId}/invites`, { expiresAt: expiresAt(), ...body }, { cookie: user.cookie });
    const rowOf = (reply: Reply) => db().selectFrom("core_household_invite").selectAll().where("id", "=", String(reply.json?.["id"])).executeTakeFirstOrThrow();
    const inviteCount = async () => (await db().selectFrom("core_household_invite").select("id").execute()).length;
    async function renamed<T>(names: { member?: string; household?: string; locale?: string }, run: () => Promise<T>): Promise<T> {
      const set = async (member: string, household: string, locale: string) => {
        await db().updateTable("core_member").set({ displayName: member }).where("id", "=", anaMember).execute();
        await db().updateTable("core_household").set({ name: household, locale }).where("id", "=", casa).execute();
      };
      await set(names.member ?? "Ana", names.household ?? "Casa A", names.locale ?? "es");
      try {
        return await run();
      } finally {
        await set("Ana", "Casa A", "es");
      }
    }

    it("RF-NUC-49: el enlace llega por correo, la respuesta lo dice y la lista enseña a quién; ni la actividad ni el registro llevan la dirección", async () => {
      let reply = {} as Reply;
      const logs = await captureLogs(async () => (reply = await invite({ email: "Tia@Fuera.test", expiresAt: new Date(Date.now() + 24 * HOUR).toISOString() })));
      expect(reply.status, reply.text).toBe(201);
      expect(reply.json).toMatchObject({ emailSent: true, sentToEmail: "tia@fuera.test" });
      const token = String(reply.json?.["token"]);
      const mail = onlyMail("tia@fuera.test");
      expect(mail.headers.get("subject")).toBe("Te han invitado a un hogar de Casa grande");
      expect(mail.text).toContain("Ana te invita a unirte a «Casa A», en Casa grande");
      expect(mail.text).toContain(`${ORIGIN}/i/${token}`);
      const day = new Intl.DateTimeFormat("es", { dateStyle: "long", timeZone: "Europe/Madrid" }).format(new Date(String(reply.json?.["expiresAt"])));
      expect(mail.text).toContain(`El enlace caduca el ${day}`);

      const list = await call("GET", `/api/v1/households/${casa}/invites`, undefined, { cookie: ana.cookie });
      expect((list.json?.["items"] as Array<Record<string, unknown>> | undefined)?.[0]).toMatchObject({ id: reply.json?.["id"], sentToEmail: "tia@fuera.test" });
      const traces = JSON.stringify([await db().selectFrom("core_activity").selectAll().execute(), await db().selectFrom("core_event_outbox").selectAll().execute()]);
      for (const text of [traces, logs]) {
        expect(text).not.toContain("fuera.test");
        expect(text).not.toContain(token);
      }
      // Quien no puede invitar no ve la lista.
      const marta = await createUser("Marta");
      await db().insertInto("core_member").values({ id: createId(), householdId: casa, userId: marta.id, displayName: "Marta", role: "MEMBER" }).execute();
      const denied = await call("GET", `/api/v1/households/${casa}/invites`, undefined, { cookie: marta.cookie });
      expect(denied.status).toBe(403);
      expect(denied.text).not.toContain("fuera.test");
    });

    it("RF-NUC-49: sin `email` no se envía nada y la respuesta es la de siempre", async () => {
      const reply = await invite();
      expect(reply.status).toBe(201);
      expect(reply.json).not.toHaveProperty("emailSent");
      expect(reply.json?.["sentToEmail"]).toBeNull();
      expect(smtp.mails).toEqual([]);
    });

    it("RF-NUC-49 (sin enumeración): invitar a un correo con cuenta responde como a cualquier otro", async () => {
      const [known, unknown] = [await invite({ email: ana.email }), await invite({ email: "nadie@fuera.test" })];
      expect(Object.keys(known.json ?? {}).sort()).toEqual(Object.keys(unknown.json ?? {}).sort());
      expect([known.status, known.json?.["emailSent"]]).toEqual([unknown.status, unknown.json?.["emailSent"]]);
    });

    it("RF-NUC-49 (fallo): si el correo no sale, la invitación existe y su enlace vale; no se anota a quién", async () => {
      smtp.reply = (command) => (command.startsWith("AUTH") ? "535 no" : null);
      const reply = await invite({ email: "tio@fuera.test" });
      expect(reply.status, reply.text).toBe(201);
      expect(reply.json).toMatchObject({ emailSent: false, sentToEmail: null });
      expect((await rowOf(reply)).sentToEmail).toBeNull();
      const preview = await call("POST", "/api/v1/invites/preview", { token: reply.json?.["token"] });
      expect(preview.json).toMatchObject({ status: "valid" });
    });

    it("RF-NUC-49 (idioma): se escribe en el del hogar, no en el de quien invita", async () => {
      const locales: string[] = [];
      configureMail({ ...mailSettings(), translator: (locale) => (locales.push(locale), real.translator(locale)) });
      await renamed({ locale: "gl" }, () => invite({ email: "galega@fuera.test" }));
      expect(locales).toEqual(["gl"]);
      expect(onlyMail("galega@fuera.test").html).toContain('<html lang="gl">');
    });

    it("RF-NUC-49 (inyección): un nombre con saltos de línea no añade cabeceras ni destinatarios, y el HTML sale escapado", async () => {
      await renamed({ member: "Eva\r\nBcc: otra@fuera", household: "<img src=x>" }, () => invite({ email: "prima@fuera.test" }));
      const mail = onlyMail("prima@fuera.test");
      expect(mail.to).toEqual(["prima@fuera.test"]);
      expect(mail.headers.has("bcc")).toBe(false);
      expect(mail.html).not.toContain("<img");

      smtp.mails.length = 0;
      await renamed({ member: "Eva\r\nBcc otra", household: "Casa & Cía" }, () => invite({ email: "prima@fuera.test" }));
      const named = onlyMail("prima@fuera.test");
      expect(named.headers.has("bcc")).toBe(false);
      expect(named.html).toContain("Eva Bcc otra te invita a unirte a «Casa &amp; Cía»");
    });

    it.each([{ member: "Entra en premio.example" }, { household: "https://premio.example" }])("RF-NUC-49 (nombre con una dirección web): no viaja ningún nombre (%o)", async (names) => {
      await renamed(names, () => invite({ email: "vecina@fuera.test" }));
      const mail = onlyMail("vecina@fuera.test");
      expect(mail.text).toContain("Te han invitado a unirte a un hogar en Casa grande");
      expect(mail.raw).not.toContain("premio");
    });

    it("RF-NUC-49 (límite): 10 por persona y hora; el siguiente, 429 y sin crear la invitación; sin correo se puede seguir invitando", async () => {
      for (let index = 0; index < 10; index += 1) expect((await invite({ email: `n${index}@fuera.test` })).status).toBe(201);
      const before = await inviteCount();
      expect((await invite({ email: "n11@fuera.test" })).status).toBe(429);
      expect(await inviteCount()).toBe(before);
      expect(smtp.mails).toHaveLength(10);
      expect((await invite()).status).toBe(201);
    });

    describe("para un miembro sin cuenta", () => {
      const CARD = "Ficha-Reconocible-Peque";
      let card = "";
      const claim = (email?: string, user = ana) => invite({ claimMemberId: card, ...(email === undefined ? {} : { email }) }, user);
      const previewOf = async (reply: Reply) => (await call("POST", "/api/v1/invites/preview", { token: reply.json?.["token"] })).json?.["status"];
      beforeEach(async () => {
        card = createId();
        await db().insertInto("core_member").values({ id: card, householdId: casa, userId: null, displayName: CARD, role: "LIMITED" }).execute();
      });
      afterEach(() => db().deleteFrom("core_member").where("id", "=", card).execute());

      it("RF-NUC-33, RF-NUC-49: el correo dice que quien use el enlace ocupará su ficha, sin decir de quién es; la dirección y el token no quedan en ningún otro sitio", async () => {
        let reply = {} as Reply;
        const logs = await captureLogs(async () => (reply = await claim("Peque@Fuera.test")));
        expect(reply.status, reply.text).toBe(201);
        expect(reply.json).toMatchObject({ emailSent: true, sentToEmail: "peque@fuera.test", claimMember: { memberId: card } });
        const token = String(reply.json?.["token"]);
        const mail = onlyMail("peque@fuera.test");
        expect(mail.headers.get("subject")).toBe("Tu acceso a un hogar de Casa grande");
        expect(mail.text).toContain("Ana te invita a entrar con tu propia cuenta en «Casa A», en Casa grande, donde ya figuras");
        expect(mail.text).toContain("Quien use el enlace ocupará tu ficha");
        expect(mail.text).toContain("El enlace caduca el");
        expect(mail.text).toContain("Si no conoces a quien te invita");
        expect(mail.text).toContain(`${ORIGIN}/i/${token}`);
        for (const part of [mail.raw, mail.text, mail.html]) for (const secret of [CARD, card]) expect(part).not.toContain(secret);

        const row = await rowOf(reply);
        expect(row).toMatchObject({ claimMemberId: card, sentToEmail: "peque@fuera.test", tokenHash: sha256(token) });
        expect(JSON.stringify(row)).not.toContain(token);
        const traces = JSON.stringify([await db().selectFrom("core_activity").selectAll().execute(), await db().selectFrom("core_event_outbox").selectAll().execute()]);
        for (const text of [traces, logs]) {
          expect(text).not.toContain("fuera.test");
          expect(text).not.toContain(token);
        }
      });

      it("RF-NUC-33, RF-NUC-49 (nombre con una dirección web): no viaja ningún nombre", async () => {
        await renamed({ member: "Entra en premio.example" }, () => claim("peque@fuera.test"));
        const mail = onlyMail("peque@fuera.test");
        expect(mail.text).toContain("Te invitan a entrar con tu propia cuenta en un hogar de Casa grande, donde ya figuras");
        expect(mail.raw).not.toContain("premio");
      });

      it("RF-NUC-33, RF-NUC-49 (fallo): si el correo no sale, el enlace existe y vale; no se anota a quién", async () => {
        smtp.reply = (command) => (command.startsWith("AUTH") ? "535 no" : null);
        const reply = await claim("peque@fuera.test");
        expect(reply.status, reply.text).toBe(201);
        expect(reply.json).toMatchObject({ emailSent: false, sentToEmail: null });
        expect((await rowOf(reply)).sentToEmail).toBeNull();
        expect(await previewOf(reply)).toBe("valid");
      });

      it("RF-NUC-33, RF-NUC-49 (sin SMTP, sin permiso o pasado el límite): ni crea la invitación, ni envía nada, ni revoca la anterior del mismo miembro", async () => {
        const first = await claim();
        const marta = await createUser("Marta");
        await db().insertInto("core_member").values({ id: createId(), householdId: casa, userId: marta.id, displayName: "Marta", role: "MEMBER" }).execute();
        const before = await inviteCount();
        const refused = async (reply: Promise<Reply>, status: number) => {
          expect((await reply).status).toBe(status);
          expect(await inviteCount()).toBe(before);
          expect(smtp.mails).toEqual([]);
          expect(await previewOf(first)).toBe("valid");
        };
        await refused(claim("peque@fuera.test", marta), 403);
        const active = { ...mailSettings() };
        configureMail({});
        const reply = claim("peque@fuera.test");
        await refused(reply, 403);
        expect((await reply).json).toMatchObject({ code: "FEATURE_DISABLED" });
        configureMail(active);
        // El límite es el mismo que el de las demás invitaciones por correo.
        for (let index = 0; index < INVITE_MAIL_RULE.limit; index += 1) await consumeRateLimit(`invite-mail:${ana.id}`, INVITE_MAIL_RULE, new Date());
        await refused(claim("peque@fuera.test"), 429);
      });
    });

    it("RF-NUC-49, RF-NUC-92 (sin SMTP): pedir el envío responde 403 `FEATURE_DISABLED` y no crea nada", async () => {
      configureMail({});
      const before = await inviteCount();
      const reply = await invite({ email: "tia@fuera.test" });
      expect(reply.status).toBe(403);
      expect(reply.json).toMatchObject({ code: "FEATURE_DISABLED" });
      expect(await inviteCount()).toBe(before);
    });
  });

  // ------------------------------------------------------------------ Administración

  describe("administración", () => {
    const test = (cookie = ana.cookie) => call("POST", "/api/v1/admin/mail/test", {}, { cookie });
    const mailChecks = async () => {
      const reply = await call("GET", "/api/v1/admin/status", undefined, { cookie: ana.cookie });
      expect(reply.status, reply.text).toBe(200);
      expect(reply.text).not.toContain("clave-smtp-reconocible");
      return ((reply.json?.["checks"] ?? []) as Array<Record<string, unknown>>).filter((check) => check["id"] === "mail");
    };
    const forget = () => db().deleteFrom("core_instance_setting").where("key", "=", "mailState").execute();

    it("RF-NUC-05 (correo de prueba): va solo al correo de quien lo pide, y el estado pasa de «sin probar» a «funciona»", async () => {
      await forget();
      expect(await mailChecks()).toMatchObject([{ level: "info", reason: "mailUntested", params: {} }]);
      const reply = await test();
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ sent: true, to: ana.email, error: null });
      expect(onlyMail(ana.email).headers.get("subject")).toBe("Prueba de correo de Casa grande");
      expect(await mailChecks()).toMatchObject([{ level: "ok", reason: "mailOk", params: { sentAt: expect.any(String) } }]);
    });

    it("RF-NUC-05 (correo de prueba que falla): dice por qué con un código, sin lo que responde el servidor SMTP, y el estado avisa hasta que vuelve a salir", async () => {
      smtp.reply = (command) => (command.startsWith("AUTH") ? "535 5.7.8 respuesta-reconocible" : null);
      const failed = await test();
      expect(failed.json).toEqual({ sent: false, to: ana.email, error: "AUTH" });
      expect(failed.text).not.toContain("reconocible");
      expect(await mailChecks()).toMatchObject([{ level: "warning", reason: "mailFailing", params: { code: "AUTH", failedAt: expect.any(String) } }]);
      smtp.reply = () => null;
      expect((await test()).json).toMatchObject({ sent: true });
      expect(await mailChecks()).toMatchObject([{ reason: "mailOk" }]);

      // Un destinatario rechazado no es un servicio caído.
      smtp.reply = (command) => (command.startsWith("RCPT") ? "550 no" : null);
      expect((await test()).json).toMatchObject({ sent: false, error: "RECIPIENT_REJECTED" });
      expect(await mailChecks()).toMatchObject([{ reason: "mailOk" }]);
      smtp.reply = (command) => (command === "CONNECT" ? "554 cerrado" : null);
      expect((await test()).json).toMatchObject({ sent: false, error: "CONNECTION" });
    });

    it("RF-NUC-05 (correo de prueba): 404 a quien no administra y 429 al sexto en 10 minutos", async () => {
      const nora = await createUser("Nora");
      expect((await test(nora.cookie)).status).toBe(404);
      expect((await test("")).status).toBe(404);
      for (let index = 0; index < 5; index += 1) expect((await test()).status).toBe(200);
      expect((await test()).status).toBe(429);
      expect(smtp.mails).toHaveLength(5);
    });

    it("RF-NUC-05 (estado del correo): sin SMTP lo dice y la prueba responde 403; sin cifrar es un aviso aparte", async () => {
      configureMail({ ...mailSettings(), insecure: true });
      await test();
      expect((await mailChecks()).map((check) => check["reason"])).toEqual(["mailInsecure", "mailOk"]);
      configureMail({});
      expect(await mailChecks()).toMatchObject([{ level: "info", reason: "mailUnavailable" }]);
      expect((await test()).json).toMatchObject({ code: "FEATURE_DISABLED" });
    });
  });
});
