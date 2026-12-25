import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { createAccountHarness, NEW_PASSWORD, ORIGIN, PASSWORD, tracesOf, withFailingNotifications, type Person, type Reply } from "@/core/account/testing";
import { setEmailByAddress } from "@/core/admin";
import { settleLastSeen } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { logger } from "@/core/kernel";
import { configureMail, MailError, mailSettings, type MailSettings } from "@/core/mail";
import { runCleanup } from "@/core/maintenance";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, jobStates, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { queuedJobRows } from "@/core/testing/password-reset";
import { startFakeSmtp, type FakeSmtp, type ReceivedMail } from "@/core/testing/smtp";
import { userCommand } from "../scripts/user";
import { ACCOUNT_EMAIL_JOB, ACCOUNT_EMAIL_MAX_ATTEMPTS, accountEmailRetryDelayMs, createPasswordReset, deliverAccountEmail, lockUser } from "@/core/users";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, coreJobs, type Bootstrapped } from "./bootstrap";

// Verificar y cambiar el correo de la cuenta (docs/spec/01-nucleo.md, RF-NUC-176 y RF-NUC-177), por HTTP
// contra PostgreSQL real y un SMTP y un proveedor de SSO falsos y locales.

const VERIFY = "/api/v1/me/email/verification";
const CHANGE = "/api/v1/me/email";
const CONFIRM = "/api/v1/me/email/confirm";
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

interface OidcProvider {
  setIdentity(identity: Record<string, unknown>): void;
  listen(): Promise<string>;
  close(): Promise<void>;
}

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
/** Larga y única: buscarla en un registro no da con ella por azar. */
const freshAddress = (name = "nueva") => `${name}-${randomUUID()}@direccion.test`;

describe.skipIf(!integrationDatabaseAvailable())("verificar y cambiar el correo (PostgreSQL y SMTP falso)", () => {
  let database: FreshDatabase;
  let smtp: FakeSmtp;
  let provider: OidcProvider;
  let issuer = "";
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let real: MailSettings;
  let queued: Array<{ name: string; payload: Record<string, unknown> }> = [];
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-account-email-"));
  const h = createAccountHarness(() => app);
  const db = () => integrationDb();

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_account_email");
    smtp = await startFakeSmtp();
    const url = new URL("../../web/e2e/support/fake-oidc-server.mjs", import.meta.url).href;
    provider = ((await import(/* @vite-ignore */ url)) as { createFakeOidcServer(): OidcProvider }).createFakeOidcServer();
    issuer = await provider.listen();
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_PUSH: "off",
        FOGARR_REGISTRATION: "open",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
        FOGARR_INSTANCE_NAME: "Casa grande",
        FOGARR_SMTP_URL: `smtp://127.0.0.1:${smtp.port}`,
        FOGARR_SMTP_TLS: "off",
        FOGARR_MAIL_FROM: "fogarr <fogarr@correo.test>",
        FOGARR_OIDC_ISSUER: issuer,
        FOGARR_OIDC_CLIENT_ID: "fogarr-e2e",
        FOGARR_OIDC_CLIENT_SECRET: "e2e-oidc-secret",
        FOGARR_OIDC_AUTO_REGISTER: "true",
      }),
    );
    app = createApp(deps);
    real = { ...mailSettings() };
  });

  beforeEach(async () => {
    smtp.mails.length = 0;
    smtp.reply = () => null;
    queued = [];
    configureMail({ ...real, enqueue: async (name, payload) => (queued.push({ name, payload }), "trabajo") });
    await db().deleteFrom("core_rate_limit").execute();
    await db().deleteFrom("core_account_email").execute();
  });

  afterAll(async () => {
    await settleLastSeen();
    await deps?.jobs.stop();
    configureMail({});
    await smtp?.close();
    await provider?.close();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ Utilidades

  const deliver = (now = new Date()) => deliverAccountEmail({ now });
  const change = (person: Pick<Person, "cookie">, email: string, password: string | null = PASSWORD) => h.as(person).send("POST", CHANGE, { email, ...(password === null ? {} : { password }) });
  const verify = (person: Pick<Person, "cookie">) => h.as(person).send("POST", VERIFY, {});
  const confirm = (person: Pick<Person, "cookie">, token: string) => h.as(person).send("POST", CONFIRM, { token });
  const security = async (person: Pick<Person, "cookie">) => (await h.as(person).ok("GET", "/api/v1/me/security")).json.email;
  const userRow = (person: Pick<Person, "id">) => db().selectFrom("core_user").select(["email", "emailVerified", "updatedAt"]).where("id", "=", person.id).executeTakeFirstOrThrow();
  const rowsOf = (person: Pick<Person, "id">) => db().selectFrom("core_account_email").selectAll().where("userId", "=", person.id).orderBy("createdAt").orderBy("kind").execute();
  const kindsOf = async (person: Pick<Person, "id">) => (await rowsOf(person)).map((row) => row.kind).sort();
  const historyOf = async (person: Pick<Person, "id">) => (await h.eventsOf(person.id)).map((event) => event.kind).filter((kind) => kind.startsWith("email."));
  const mailsTo = (email: string) => smtp.mails.filter((mail) => mail.to.includes(email));
  const onlyMail = (email: string): ReceivedMail => {
    const mails = mailsTo(email);
    expect(mails).toHaveLength(1);
    return mails[0] as ReceivedMail;
  };
  const tokenIn = (mail: ReceivedMail) => {
    const token = /https:\/\/fogarr\.test\/confirm-email#token=([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1];
    if (!token) throw new Error("el correo no lleva el enlace");
    return token;
  };
  const accepted = (reply: Reply) => {
    expect(reply.status, reply.text).toBe(202);
    expect(reply.json).toEqual({ accepted: true });
  };
  const invalid = (reply: Reply) => {
    expect(reply.status, reply.text).toBe(403);
    expect(reply.json).toMatchObject({ code: "EMAIL_LINK_INVALID" });
  };
  /** Pide el cambio, envía y devuelve el token que ha llegado a la dirección nueva. */
  async function changeToken(person: Person, email: string): Promise<string> {
    accepted(await change(person, email));
    await deliver();
    return tokenIn(mailsTo(email).at(-1) as ReceivedMail);
  }
  async function verifyToken(person: Person): Promise<string> {
    accepted(await verify(person));
    await deliver();
    return tokenIn(mailsTo(person.email).at(-1) as ReceivedMail);
  }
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
  /** Sustituye el envío y guarda el token de cada mensaje, llegue o no. */
  function interceptSend(send: (token: string | null) => Promise<void>): string[] {
    const tokens: string[] = [];
    configureMail({
      ...mailSettings(),
      transport: {
        send: async (mail) => {
          const token = /#token=([\w-]+)/.exec(mail.text)?.[1] ?? null;
          if (token) tokens.push(token);
          await send(token);
        },
      },
    });
    return tokens;
  }

  // ------------------------------------------------------------------ Verificar

  describe("verificar", () => {
    it("RF-NUC-176: el enlace llega al correo de la cuenta, vale 24 horas y una vez, y deja el correo verificado; nada se envía sin pedirlo", async () => {
      const ana = await h.createPerson("Ana");
      await deliver();
      expect(smtp.mails).toEqual([]);
      expect(await security(ana)).toEqual({ address: ana.email, verified: false, pendingAddress: null });

      accepted(await verify(ana));
      expect(queued).toEqual([{ name: ACCOUNT_EMAIL_JOB, payload: {} }]);
      expect(await rowsOf(ana)).toMatchObject([{ kind: "VERIFY", address: ana.email, tokenHash: null, attempts: 0 }]);
      const sentAt = new Date();
      expect(await deliver(sentAt)).toEqual({ sent: 1, skipped: 0, retried: 0, failed: 0 });
      const mail = onlyMail(ana.email);
      expect(mail.headers.get("subject")).toBe("Verificar tu correo de Casa grande");
      const token = tokenIn(mail);
      expect(mail.html).toContain(`#token=${token}`);
      const [row] = await rowsOf(ana);
      expect(row).toMatchObject({ tokenHash: sha256(token), nextAttemptAt: null, expiresAt: new Date(sentAt.getTime() + DAY) });
      // Enviado: no vuelve a salir.
      expect(await deliver(new Date(sentAt.getTime() + HOUR))).toMatchObject({ sent: 0 });

      const reply = await confirm(ana, token);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ email: ana.email, changed: false });
      expect(await security(ana)).toEqual({ address: ana.email, verified: true, pendingAddress: null });
      expect(await rowsOf(ana)).toEqual([]);
      invalid(await confirm(ana, token));
      expect(await historyOf(ana)).toEqual(["email.verificationRequested", "email.verified"]);
      // Verificar no avisa a nadie ni cierra nada.
      expect(smtp.mails).toHaveLength(1);
      expect((await h.as(ana).get("/api/v1/me")).status).toBe(200);

      // Ya verificado: se acepta sin enviar ni anotar nada.
      accepted(await verify(ana));
      expect(await rowsOf(ana)).toEqual([]);
      expect(await historyOf(ana)).toHaveLength(2);
    });

    it("RF-NUC-176: una cuenta sin correo se acepta sin enviar nada", async () => {
      const ana = await h.createPerson("Ana");
      await db().updateTable("core_user").set({ email: null }).where("id", "=", ana.id).execute();
      accepted(await verify(ana));
      expect(await rowsOf(ana)).toEqual([]);
      expect(await security(ana)).toEqual({ address: null, verified: false, pendingAddress: null });
    });

    it("RF-NUC-176: uno nuevo anula el anterior", async () => {
      const ana = await h.createPerson("Ana");
      const first = await verifyToken(ana);
      const second = await verifyToken(ana);
      expect(second).not.toBe(first);
      invalid(await confirm(ana, first));
      expect((await confirm(ana, second)).status).toBe(200);
    });

    it("RF-NUC-176: caducado, inventado, mal formado o de una dirección que ya no es la de la cuenta responde siempre lo mismo", async () => {
      const ana = await h.createPerson("Ana");
      const token = await verifyToken(ana);
      const replies = [await confirm(ana, "x"), await confirm(ana, "A".repeat(43))];
      await db().updateTable("core_account_email").set({ expiresAt: new Date(Date.now() - 1000) }).where("userId", "=", ana.id).execute();
      replies.push(await confirm(ana, token));
      await db().updateTable("core_account_email").set({ expiresAt: new Date(Date.now() + HOUR) }).where("userId", "=", ana.id).execute();
      await db().updateTable("core_user").set({ email: freshAddress() }).where("id", "=", ana.id).execute();
      replies.push(await confirm(ana, token));
      for (const reply of replies) invalid(reply);
      expect(new Set(replies.map((reply) => reply.text)).size).toBe(1);
      expect((await userRow(ana)).emailVerified).toBe(false);
    });

    it("RF-NUC-176: solo vale con la sesión de esa cuenta; sin sesión o con la de otra no hace nada y sigue valiendo", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const token = await verifyToken(ana);
      expect((await h.call("POST", CONFIRM, { token })).status).toBe(401);
      invalid(await confirm(eva, token));
      expect((await userRow(eva)).emailVerified).toBe(false);
      expect((await confirm(ana, token)).status).toBe(200);
    });

    it("RF-NUC-176, RF-NUC-177: ni un dispositivo, ni una clave de API, ni quien no ha entrado pueden usar ninguna de las tres rutas", async () => {
      const ana = await h.createPerson("Ana");
      const { accessToken } = await h.pair(ana);
      const { key } = await h.createKey(ana);
      const token = await verifyToken(ana);
      for (const [url, body] of [[VERIFY, {}], [CHANGE, { email: freshAddress(), password: PASSWORD }], [CONFIRM, { token }]] as const) {
        for (const bearer of [accessToken, key]) {
          const reply = await h.call("POST", url, body, { bearer });
          expect(reply.status, `${url} ${reply.text}`).toBe(403);
          expect(reply.json.code).toBe("FORBIDDEN");
        }
        expect((await h.call("POST", url, body)).status).toBe(401);
      }
      expect(await kindsOf(ana)).toEqual(["VERIFY"]);
      expect((await userRow(ana)).emailVerified).toBe(false);
    });

    it("RF-NUC-176 (límites): 5 enlaces por hora entre verificar y cambiar, y 10 confirmaciones en 10 minutos; los de otra persona no cuentan", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      for (let index = 0; index < 3; index += 1) accepted(await verify(ana));
      for (let index = 0; index < 2; index += 1) accepted(await change(ana, freshAddress()));
      for (const blocked of [await verify(ana), await change(ana, freshAddress())]) {
        expect(blocked.status).toBe(429);
        expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
      }
      accepted(await verify(eva));
      for (let index = 0; index < 10; index += 1) invalid(await confirm(ana, "A".repeat(43)));
      const blocked = await confirm(ana, "A".repeat(43));
      expect(blocked.status).toBe(429);
      expect(blocked.json.data.retryAfterSeconds).toBeGreaterThan(0);
      invalid(await confirm(eva, "A".repeat(43)));
    });
  });

  // ------------------------------------------------------------------ Cambiar

  describe("cambiar", () => {
    it("RF-NUC-177 (c, d): no cambia hasta abrir el enlace; se avisa a la anterior al pedirlo y al completarse, sin decir la nueva, y en el hogar personal; se entra con el nuevo", async () => {
      const ana = await h.createPerson("Ana");
      const device = await h.pair(ana);
      const { key } = await h.createKey(ana);
      const other = await h.openSession(ana.email);
      const before = await userRow(ana);
      const address = freshAddress();
      accepted(await change(ana, `  ${address.toUpperCase()} `));
      expect(await kindsOf(ana)).toEqual(["CHANGE", "NOTICE_REQUESTED"]);
      expect(await security(ana)).toEqual({ address: ana.email, verified: false, pendingAddress: address });
      const sentAt = new Date();
      expect(await deliver(sentAt)).toMatchObject({ sent: 2 });

      const notice = onlyMail(ana.email);
      expect(notice.headers.get("subject")).toBe("Han pedido cambiar el correo de tu cuenta de Casa grande");
      expect(notice.text).toContain(`${ORIGIN}/account/security`);
      const mail = onlyMail(address);
      expect(mail.headers.get("subject")).toBe("Confirmar tu correo nuevo de Casa grande");
      const token = tokenIn(mail);
      // El aviso sale antes que el enlace, y al enviarse se borra.
      expect(smtp.mails[0]).toBe(notice);
      expect(await rowsOf(ana)).toMatchObject([{ kind: "CHANGE", tokenHash: sha256(token), nextAttemptAt: null, expiresAt: new Date(sentAt.getTime() + HOUR) }]);
      expect(await userRow(ana)).toEqual(before);

      smtp.mails.length = 0;
      const reply = await confirm(ana, token);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ email: address, changed: true });
      expect(await userRow(ana)).toMatchObject({ email: address, emailVerified: true });
      expect((await userRow(ana)).updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
      expect(await security(ana)).toEqual({ address, verified: true, pendingAddress: null });
      expect(await rowsOf(ana)).toMatchObject([{ kind: "NOTICE_CHANGED", address: ana.email, tokenHash: null }]);
      await deliver();
      const last = onlyMail(ana.email);
      expect(last.headers.get("subject")).toBe("El correo de tu cuenta de Casa grande ha cambiado");
      for (const sent of [notice, last]) expect(sent.raw + sent.text + sent.html).not.toContain(address);
      expect(mail.raw + mail.text + mail.html).not.toContain(ana.email);
      expect(mailsTo(address)).toEqual([]);
      expect(await rowsOf(ana)).toEqual([]);

      const { householdId, memberId } = await h.personalHousehold(ana);
      const inbox = await db().selectFrom("core_notification").selectAll().where("householdId", "=", householdId).where("type", "=", "core.account.emailChanged").execute();
      expect(inbox).toMatchObject([{ recipientMemberId: memberId, emailStatus: "SKIPPED" }]);
      expect(JSON.stringify(inbox)).not.toContain("@");
      expect((await h.as(ana).ok("GET", `/api/v1/households/${householdId}/notifications`)).text).toContain("Tu correo ha cambiado");

      // Sesiones, dispositivos y claves siguen.
      for (const cookie of [ana.cookie, other]) expect((await h.call("GET", "/api/v1/me", undefined, { cookie })).status).toBe(200);
      for (const bearer of [device.accessToken, key]) expect((await h.call("GET", "/api/v1/me", undefined, { bearer })).status).toBe(200);
      expect((await h.call("POST", "/api/auth/sign-in/email", { email: ana.email, password: PASSWORD })).status).toBe(401);
      await h.openSession(address);
      expect(await historyOf(ana)).toEqual(["email.changeRequested", "email.changed"]);
      invalid(await confirm(ana, token));
    });

    it("RF-NUC-177 (confirmar quién eres): sin contraseña o con una mala no se pide nada, y los fallos no gastan los enlaces; el mismo correo se rechaza solo después", async () => {
      const ana = await h.createPerson("Ana");
      expect((await change(ana, freshAddress(), null)).json).toMatchObject({ code: "CONFIRMATION_REQUIRED", data: { method: "password" } });
      expect((await change(ana, freshAddress(), "otra-que-no-es")).json).toMatchObject({ code: "PASSWORD_INCORRECT" });
      expect((await change(ana, ana.email, "otra-que-no-es")).json).toMatchObject({ code: "PASSWORD_INCORRECT" });
      expect(await db().selectFrom("core_rate_limit").select("key").where("key", "=", `email-link:${ana.id}`).execute()).toEqual([]);
      const same = await change(ana, ana.email.toUpperCase());
      expect(same.status).toBe(409);
      expect(same.json).toMatchObject({ code: "EMAIL_UNCHANGED" });
      expect(await rowsOf(ana)).toEqual([]);
      expect(await historyOf(ana)).toEqual([]);
    });

    it("RF-NUC-177 (sin contraseña): vale haber entrado hace menos de 10 minutos; con una sesión vieja, no", async () => {
      const ana = await h.createPerson("Ana");
      await h.makeSsoOnly(ana);
      accepted(await change(ana, freshAddress(), null));
      await db().updateTable("core_session").set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where("userId", "=", ana.id).execute();
      const reply = await change(ana, freshAddress(), null);
      expect(reply.status).toBe(403);
      expect(reply.json).toMatchObject({ code: "CONFIRMATION_REQUIRED", data: { method: "signIn" } });
    });

    it("RF-NUC-177 (a): pedir un correo de otra cuenta responde y envía lo mismo que uno libre, y el enlace no vale al abrirlo", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const free = freshAddress();
      const taken = await change(ana, eva.email);
      const takenSecurity = await security(ana);
      const takenRows = (await rowsOf(ana)).map((row) => [row.kind, row.nextAttemptAt !== null]);
      await deliver();
      const token = tokenIn(onlyMail(eva.email));
      const reply = await confirm(ana, token);
      const unoccupied = await change(ana, free);
      accepted(taken);
      expect([unoccupied.status, unoccupied.text, [...unoccupied.headers.keys()].sort()]).toEqual([taken.status, taken.text, [...taken.headers.keys()].sort()]);
      expect(takenSecurity).toEqual({ address: ana.email, verified: false, pendingAddress: eva.email });
      expect((await rowsOf(ana)).map((row) => [row.kind, row.nextAttemptAt !== null])).toEqual(takenRows);
      await deliver();
      const shape = (mail: ReceivedMail) => [mail.headers.get("subject"), mail.text.replace(/#token=[\w-]+/, "")];
      expect(shape(onlyMail(free))).toEqual(shape(onlyMail(eva.email)));

      invalid(reply);
      expect(reply.text).toBe((await confirm(ana, "A".repeat(43))).text);
      expect((await userRow(ana)).email).toBe(ana.email);
      expect(await userRow(eva)).toMatchObject({ email: eva.email, emailVerified: false });
      // Quien recibe el enlace tampoco gana nada con él.
      invalid(await confirm(eva, tokenIn(onlyMail(free))));
    });

    it("RF-NUC-177 (a): si otra persona ocupa la dirección mientras tanto, el enlace deja de valer y nada queda a medias", async () => {
      const ana = await h.createPerson("Ana");
      const address = freshAddress();
      const token = await changeToken(ana, address);
      await createPasswordReset(ana.email, { now: new Date() });
      await h.createPerson("Eva", { email: address });
      smtp.mails.length = 0;
      invalid(await confirm(ana, token));
      expect((await userRow(ana)).email).toBe(ana.email);
      expect(await historyOf(ana)).toEqual(["email.changeRequested"]);
      expect(await db().selectFrom("core_verification").select("id").where("value", "=", ana.id).execute()).toHaveLength(1);
      await deliver();
      expect(smtp.mails).toEqual([]);
    });

    it("RF-NUC-177 (a): dos cuentas que confirman a la vez la misma dirección: solo una se la queda", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const address = freshAddress();
      const tokens = [await changeToken(ana, address), await changeToken(eva, address)] as const;
      const replies = await Promise.all([confirm(ana, tokens[0]), confirm(eva, tokens[1])]);
      expect(replies.map((reply) => reply.status).sort()).toEqual([200, 403]);
      invalid(replies.find((reply) => reply.status === 403) as Reply);
      expect(await db().selectFrom("core_user").select("id").where("email", "=", address).execute()).toHaveLength(1);
    });

    it("RF-NUC-177 (a, límite): a una dirección salen 3 mensajes por hora, los pida quien los pida; el siguiente no sale y nada lo delata", async () => {
      const people = [await h.createPerson("Ana"), await h.createPerson("Eva"), await h.createPerson("Leo"), await h.createPerson("Mar")] as const;
      const address = freshAddress();
      const previous = await changeToken(people[3], freshAddress("anterior"));
      const seen: unknown[] = [];
      for (const person of people) {
        const reply = await change(person, address);
        accepted(reply);
        seen.push([reply.text, [...reply.headers.keys()].sort(), (await security(person)).pendingAddress, await kindsOf(person).then((kinds) => kinds.includes("CHANGE"))]);
      }
      expect(new Set(seen.map((item) => JSON.stringify(item))).size).toBe(1);
      smtp.mails.length = 0;
      await deliver();
      expect(mailsTo(address)).toHaveLength(3);
      // El aviso a la anterior sale igual, y el cambio que tenía pendiente queda anulado como siempre.
      for (const person of people) onlyMail(person.email);
      invalid(await confirm(people[3], previous));
      expect((await historyOf(people[3])).filter((kind) => kind === "email.changeRequested")).toHaveLength(2);
      const keys = JSON.stringify(await db().selectFrom("core_rate_limit").select("key").execute());
      expect(keys).toContain(sha256(address));
      expect(keys).not.toContain(address);
    });

    it("RF-NUC-177 (a, límite): lo que se sustituye antes de salir no gasta el tope de la dirección, y el de los avisos va aparte", async () => {
      const [ana, eva, nil] = [await h.createPerson("Ana"), await h.createPerson("Eva"), await h.createPerson("Nil")];
      const address = freshAddress();
      // Eva insiste con la dirección que quiere Ana: solo sale su último enlace.
      for (let index = 0; index < 4; index += 1) accepted(await change(eva, address));
      await deliver();
      expect(mailsTo(address)).toHaveLength(1);
      expect((await confirm(ana, await changeToken(ana, address))).status).toBe(200);
      // Agotar los enlaces hacia una dirección no deja a su dueño sin avisos.
      for (const name of ["Leo", "Mar", "Sol"]) accepted(await change(await h.createPerson(name), nil.email));
      await deliver();
      smtp.mails.length = 0;
      accepted(await change(nil, freshAddress()));
      await deliver();
      onlyMail(nil.email);
    });

    it("RF-NUC-176, RF-NUC-177 (límite): soltar y volver a registrar una dirección no permite mandarle más correos", async () => {
      const target = freshAddress("ajena");
      for (let round = 0; round < 5; round += 1) {
        const person = await h.createPerson("Eva");
        await db().updateTable("core_user").set({ email: target }).where("id", "=", person.id).execute();
        for (let index = 0; index < 3; index += 1) {
          accepted(await verify(person));
          await deliver();
        }
        const token = await changeToken(person, freshAddress());
        expect((await confirm(person, token)).status).toBe(200);
        await deliver();
      }
      const subjects = mailsTo(target).map((mail) => mail.headers.get("subject"));
      expect(subjects).toHaveLength(9);
      expect(new Set(subjects).size).toBe(3);
    });

    it("RF-NUC-177 (e): cerrar otra sesión, o las demás aunque no haya, anula el cambio pendiente; salir de la propia, no", async () => {
      const ana = await h.createPerson("Ana");
      const thief = { cookie: await h.openSession(ana.email) };
      const address = freshAddress("ladron");
      accepted(await change(thief, address));
      await deliver();
      const stolen = tokenIn(onlyMail(address));
      const other = (await h.as(ana).ok("GET", "/api/v1/me/sessions")).json.items.find((item: { current: boolean }) => !item.current);
      expect((await h.as(ana).send("DELETE", `/api/v1/me/sessions/${other.id}`)).status).toBe(200);
      invalid(await confirm(ana, stolen));
      expect((await userRow(ana)).email).toBe(ana.email);

      const again = await changeToken(ana, freshAddress());
      expect((await h.as(ana).send("POST", "/api/v1/me/sessions/revoke-others")).json).toEqual({ revoked: 0 });
      expect((await security(ana)).pendingAddress).toBeNull();
      invalid(await confirm(ana, again));
    });

    it("RF-NUC-177 (recuperar): quien administra el servidor devuelve el correo: corta todos los accesos y ningún enlace anterior vale", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const taken = freshAddress("ladron");
      expect((await confirm(ana, await changeToken(ana, taken))).status).toBe(200);
      const pending = await changeToken(ana, freshAddress("otra"));
      const reset = await createPasswordReset(taken, { now: new Date() });
      await expect(setEmailByAddress(taken, eva.email, { now: new Date() })).rejects.toMatchObject({ code: "EMAIL_TAKEN" });
      expect(await setEmailByAddress(freshAddress("nadie"), ana.email, { now: new Date() })).toBeNull();
      expect((await h.as(ana).get("/api/v1/me")).status).toBe(200);

      expect(await setEmailByAddress(taken, ana.email, { now: new Date() })).toMatchObject({ disabled: false, revoked: { sessions: 1 } });
      expect(await userRow(ana)).toMatchObject({ email: ana.email, emailVerified: false });
      expect((await h.as(ana).get("/api/v1/me")).status).toBe(401);
      expect((await h.call("POST", "/api/v1/password-reset", { token: reset?.token, password: NEW_PASSWORD })).json).toMatchObject({ code: "RESET_LINK_INVALID" });
      const back = { cookie: await h.openSession(ana.email) };
      invalid(await confirm(back, pending));
      expect((await h.eventsOf(ana.id)).filter((event) => event.kind === "email.changed")).toHaveLength(2);
    });

    it("RF-NUC-177 (b): de dos peticiones seguidas solo vale la última, también si la primera no había salido", async () => {
      const ana = await h.createPerson("Ana");
      const [first, second, third] = [freshAddress("primera"), freshAddress("segunda"), freshAddress("tercera")];
      const token = await changeToken(ana, first);
      accepted(await change(ana, second));
      accepted(await change(ana, third));
      expect((await security(ana)).pendingAddress).toBe(third);
      await deliver();
      expect(mailsTo(second)).toEqual([]);
      invalid(await confirm(ana, token));
      expect((await confirm(ana, tokenIn(onlyMail(third)))).json).toEqual({ email: third, changed: true });
    });

    it("RF-NUC-177 (b): dos peticiones a la vez dejan una sola pendiente; dos confirmaciones a la vez, un solo cambio", async () => {
      const ana = await h.createPerson("Ana");
      const addresses = [freshAddress(), freshAddress()];
      for (const reply of await Promise.all(addresses.map((address) => change(ana, address)))) accepted(reply);
      expect((await kindsOf(ana)).filter((kind) => kind === "CHANGE")).toHaveLength(1);
      await deliver();
      const { pendingAddress } = await security(ana);
      const token = tokenIn(onlyMail(pendingAddress));
      const replies = await Promise.all([confirm(ana, token), confirm(ana, token), confirm(ana, token)]);
      expect(replies.map((reply) => reply.status).sort()).toEqual([200, 403, 403]);
      expect((await historyOf(ana)).filter((kind) => kind === "email.changed")).toHaveLength(1);
      expect((await kindsOf(ana)).filter((kind) => kind === "NOTICE_CHANGED")).toHaveLength(1);
    });

    it("RF-NUC-177 (d): completarlo anula los enlaces de contraseña y el de verificar pendientes, y el aviso de «lo han pedido» que aún no había salido", async () => {
      const ana = await h.createPerson("Ana");
      const reset = await createPasswordReset(ana.email, { now: new Date() });
      const verification = await verifyToken(ana);
      const address = freshAddress();
      smtp.reply = (command) => (command.startsWith("RCPT") && command.includes(ana.email) ? "451 ahora no" : null);
      const token = await changeToken(ana, address);
      expect(await kindsOf(ana)).toEqual(["CHANGE", "NOTICE_REQUESTED", "VERIFY"]);
      expect((await confirm(ana, token)).status).toBe(200);
      expect(await kindsOf(ana)).toEqual(["NOTICE_CHANGED"]);
      invalid(await confirm(ana, verification));
      expect((await h.call("POST", "/api/v1/password-reset", { token: reset?.token, password: NEW_PASSWORD })).json).toMatchObject({ code: "RESET_LINK_INVALID" });
      await h.openSession(address);
    });

    it("RF-NUC-177 (e): cambiar o restablecer la contraseña y desactivar la cuenta anulan el cambio pendiente, enviado o no; los avisos siguen", async () => {
      const cut: Array<[string, (person: Person) => Promise<unknown>]> = [
        ["cambiar", (person) => h.as(person).ok("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })],
        ["restablecer", async (person) => h.ok("POST", "/api/v1/password-reset", { token: (await createPasswordReset(person.email, { now: new Date() }))?.token, password: NEW_PASSWORD })],
        [
          "desactivar",
          async (person) => {
            const admin = await h.createPerson("Admin");
            await db().updateTable("core_user").set({ isInstanceAdmin: true }).where("id", "=", admin.id).execute();
            await db().updateTable("core_session").set({ adminConfirmedAt: new Date() }).where("userId", "=", admin.id).execute();
            await h.as(admin).ok("PATCH", `/api/v1/admin/users/${person.id}`, { disabled: true });
          },
        ],
      ];
      for (const [name, act] of cut) {
        const [sent, waiting] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
        const token = await changeToken(sent, freshAddress());
        const unsent = freshAddress();
        accepted(await change(waiting, unsent));
        await act(sent);
        await act(waiting);
        expect(await kindsOf(sent), name).toEqual([]);
        expect(await kindsOf(waiting), name).toEqual(["NOTICE_REQUESTED"]);
        await deliver();
        expect(mailsTo(unsent), name).toEqual([]);
        onlyMail(waiting.email);
        if (name !== "desactivar") {
          const cookie = await h.openSession(sent.email, { password: NEW_PASSWORD });
          invalid(await confirm({ cookie }, token));
        }
        expect((await userRow(sent)).email).toBe(sent.email);
      }
    });

    it("RF-NUC-177 (cuenta desactivada a medias): ni se pide, ni se confirma, ni se envía el enlace", async () => {
      const ana = await h.createPerson("Ana");
      const token = await changeToken(ana, freshAddress());
      const confirming = await holdInTransaction((trx) => trx.updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", ana.id).execute());
      const pending = confirm(ana, token);
      await waitForLockWaiters(1);
      await confirming.release();
      invalid(await pending);
      expect((await userRow(ana)).email).toBe(ana.email);

      const eva = await h.createPerson("Eva");
      const address = freshAddress();
      accepted(await change(eva, address));
      await db().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", eva.id).execute();
      expect(await deliver()).toEqual({ sent: 1, skipped: 1, retried: 0, failed: 0 });
      onlyMail(eva.email);
      expect(mailsTo(address)).toEqual([]);
      expect((await change(eva, freshAddress())).status).toBe(401);
      expect((await verify(eva)).status).toBe(401);
    });

    it("RF-NUC-177 (sesión cerrada a medias): cerrarla mientras se confirma impide el cambio", async () => {
      const ana = await h.createPerson("Ana");
      const token = await changeToken(ana, freshAddress());
      const closing = await holdInTransaction(async (trx) => {
        await trx.selectFrom("core_user").select("id").where("id", "=", ana.id).forNoKeyUpdate().execute();
        await trx.deleteFrom("core_session").where("userId", "=", ana.id).execute();
      });
      const pending = confirm(ana, token);
      await waitForLockWaiters(1);
      await closing.release();
      expect((await pending).status).toBe(401);
      expect((await userRow(ana)).email).toBe(ana.email);
    });

    it("RF-NUC-177: si falla el aviso, no cambia nada y el enlace sigue valiendo", async () => {
      const ana = await h.createPerson("Ana");
      const address = freshAddress();
      const token = await changeToken(ana, address);
      await captureLogs(() => withFailingNotifications(async () => expect((await confirm(ana, token)).status).toBe(500)));
      expect((await userRow(ana)).email).toBe(ana.email);
      expect((await confirm(ana, token)).status).toBe(200);
    });

    it("RF-NUC-177: una cuenta sin correo puede poner uno; no hay dirección anterior a la que avisar", async () => {
      const ana = await h.createPerson("Ana");
      await db().updateTable("core_user").set({ email: null }).where("id", "=", ana.id).execute();
      const address = freshAddress();
      const token = await changeToken(ana, address);
      expect((await confirm(ana, token)).json).toEqual({ email: address, changed: true });
      expect(await rowsOf(ana)).toEqual([]);
      expect(smtp.mails).toHaveLength(1);
    });

    it("RF-NUC-176, RF-NUC-177 (sin SMTP): 403 `FEATURE_DISABLED` y ningún envío pendiente sale", async () => {
      const ana = await h.createPerson("Ana");
      accepted(await verify(ana));
      configureMail({});
      for (const reply of [await verify(ana), await change(ana, freshAddress())]) {
        expect(reply.status).toBe(403);
        expect(reply.json).toMatchObject({ code: "FEATURE_DISABLED" });
      }
      expect(await deliver()).toEqual({ sent: 0, skipped: 0, retried: 0, failed: 0 });
      expect(await rowsOf(ana)).toMatchObject([{ kind: "VERIFY", attempts: 0 }]);
      const names = (extra: object) => coreJobs({ FOGARR_ACTIVITY_RETENTION_DAYS: 730, FOGARR_BACKUP_CRON: "off", FOGARR_BACKUP_KEEP: 7, FOGARR_DATA_DIR: "/tmp", FOGARR_PUSH: "off", ...extra }).map((job) => job.name);
      expect(names({})).not.toContain(ACCOUNT_EMAIL_JOB);
      expect(names({ FOGARR_SMTP_URL: "smtp://x" })).toContain(ACCOUNT_EMAIL_JOB);
    });

    it("RF-NUC-177 (f), RF-NUC-16: el SSO sigue entrando en su cuenta por emisor y `sub`, y otra identidad con el correo nuevo o el antiguo no entra en ella", async () => {
      const ana = await h.createPerson("Ana");
      const sub = `sub-${randomUUID()}`;
      await db().insertInto("core_account").values({ id: createId(), userId: ana.id, providerId: "oidc", accountId: `${issuer}#${sub}` }).execute();
      const cookiesOf = (reply: { headers: Headers }) => reply.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
      /** Quién ha entrado; `null` si nadie. */
      const enter = async (identity: { sub: string; email: string }): Promise<string | null> => {
        provider.setIdentity({ ...identity, email_verified: true, name: "Alguien" });
        const started = await h.ok("POST", "/api/auth/sign-in/social", {});
        const back = new URL((await fetch(String(started.json.url), { redirect: "manual" })).headers.get("location") ?? "");
        const reply = await h.call("GET", back.pathname + back.search, undefined, { cookie: cookiesOf(started).join("; ") });
        const cookie = cookiesOf(reply).find((value) => value?.startsWith("__Secure-fogarr_session=") && value.length > 30);
        return cookie ? String((await h.ok("GET", "/api/v1/me", undefined, { cookie })).json.id) : null;
      };
      expect(await enter({ sub, email: ana.email })).toBe(ana.id);

      const address = freshAddress();
      expect((await confirm(ana, await changeToken(ana, address))).status).toBe(200);
      // El proveedor sigue diciendo el antiguo: el correo de la cuenta no vuelve atrás.
      expect(await enter({ sub, email: ana.email })).toBe(ana.id);
      expect(await userRow(ana)).toMatchObject({ email: address, emailVerified: true });
      expect(await enter({ sub: `sub-${randomUUID()}`, email: address })).toBeNull();
      // El antiguo ha quedado libre: quien lo tenga en el proveedor recibe una cuenta NUEVA.
      const newcomer = await enter({ sub: `sub-${randomUUID()}`, email: ana.email });
      expect(newcomer).not.toBeNull();
      expect(newcomer).not.toBe(ana.id);
      expect(await db().selectFrom("core_account").select("userId").where("userId", "=", ana.id).where("providerId", "=", "oidc").execute()).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------ Envío

  describe("envío", () => {
    it("RF-NUC-177 (g): ni el registro, ni el historial, ni la actividad ni ninguna otra tabla llevan la dirección ni el token", async () => {
      const ana = await h.createPerson("Ana", { email: freshAddress("antigua") });
      const address = freshAddress();
      let token = "";
      const logs = await captureLogs(async () => {
        await verifyToken(ana);
        smtp.reply = (command) => (command.startsWith("RCPT") ? `451 <${address}> ahora no` : null);
        accepted(await change(ana, address));
        await deliver();
        smtp.reply = () => null;
        await deliver(new Date(Date.now() + accountEmailRetryDelayMs(1)));
        token = tokenIn(onlyMail(address));
        expect(await tracesOf(address)).toEqual(["core_account_email.address"]);
        expect(await tracesOf(token)).toEqual([]);
        expect(await tracesOf(sha256(token))).toEqual(["core_account_email.tokenHash"]);
        expect((await confirm(ana, token)).status).toBe(200);
      });
      expect(logs).toContain("RECIPIENT_REJECTED");
      for (const secret of [address, ana.email, token, sha256(token)]) expect(logs).not.toContain(secret);
      expect(await tracesOf(address)).toEqual(["core_user.email"]);
      expect(await tracesOf(ana.email)).toEqual(["core_account_email.address"]);
      expect((await h.eventsOf(ana.id)).filter((event) => event.kind.startsWith("email.")).map((event) => event.detail)).toEqual([null, null, null]);
      expect(JSON.stringify(queued)).not.toContain("@");
    });

    it("RF-NUC-177 (g, cola de verdad): el trabajo sale por pg-boss y en la cola no hay ni el token ni la dirección", async () => {
      const ana = await h.createPerson("Ana");
      const address = freshAddress();
      configureMail(real);
      await deps.jobs.start();
      try {
        accepted(await change(ana, address));
        await vi.waitFor(async () => expect(await jobStates(ACCOUNT_EMAIL_JOB)).toContain("completed"), { timeout: 20_000, interval: 100 });
      } finally {
        await deps.jobs.stop();
      }
      const token = tokenIn(onlyMail(address));
      const rows = (await queuedJobRows(ACCOUNT_EMAIL_JOB)).join("\n");
      expect(rows).toContain(ACCOUNT_EMAIL_JOB);
      for (const secret of [token, sha256(token), address, ana.email, ana.id]) expect(rows).not.toContain(secret);
    });

    it("RF-NUC-176: que no se pueda adelantar el envío no cambia la respuesta; sale en el pase siguiente", async () => {
      const ana = await h.createPerson("Ana");
      configureMail({ ...mailSettings(), enqueue: async () => Promise.reject(new Error("cola rota")) });
      const logs = await captureLogs(async () => accepted(await verify(ana)));
      expect(logs).toContain("cola rota");
      expect(logs).not.toContain(ana.email);
      await deliver();
      onlyMail(ana.email);
    });

    it("RF-NUC-176 (reintento): el enlace de un envío fallido no vale, se espera cada vez más, el siguiente lleva otro, y tras el quinto se abandona", async () => {
      const ana = await h.createPerson("Ana");
      accepted(await verify(ana));
      const refused = interceptSend(async () => Promise.reject(new MailError("CONNECTION", true)));
      let now = new Date();
      expect(await deliver(now)).toMatchObject({ retried: 1, failed: 0 });
      expect(await rowsOf(ana)).toMatchObject([{ attempts: 1, tokenHash: null, nextAttemptAt: new Date(now.getTime() + accountEmailRetryDelayMs(1)) }]);
      invalid(await confirm(ana, refused[0] ?? ""));
      // Antes de tiempo, nada.
      expect(await deliver(new Date(now.getTime() + 1000))).toMatchObject({ retried: 0 });
      for (let attempt = 1; attempt < ACCOUNT_EMAIL_MAX_ATTEMPTS; attempt += 1) {
        now = new Date(now.getTime() + accountEmailRetryDelayMs(attempt));
        const isLast = attempt === ACCOUNT_EMAIL_MAX_ATTEMPTS - 1;
        expect(await deliver(now)).toMatchObject(isLast ? { failed: 1, retried: 0 } : { failed: 0, retried: 1 });
      }
      expect(new Set(refused).size).toBe(ACCOUNT_EMAIL_MAX_ATTEMPTS);
      expect(await rowsOf(ana)).toEqual([]);
    });

    it("RF-NUC-177 (rechazo): una dirección que no existe se abandona sin reintentar y no afecta a los demás; un fallo del servicio corta el pase sin gastar intentos", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const address = freshAddress();
      accepted(await change(ana, address));
      accepted(await verify(eva));
      smtp.reply = (command) => (command === "MESSAGE" ? "451 ahora no" : null);
      expect(await deliver()).toEqual({ sent: 0, skipped: 0, retried: 1, failed: 0 });
      expect((await db().selectFrom("core_account_email").select("attempts").orderBy("attempts").execute()).map((row) => row.attempts)).toEqual([0, 0, 1]);

      smtp.reply = (command) => (command.startsWith("RCPT") && command.includes(address) ? "550 no existe" : null);
      expect(await deliver()).toEqual({ sent: 1, skipped: 0, retried: 0, failed: 1 });
      onlyMail(eva.email);
      expect(await kindsOf(ana)).toEqual(["NOTICE_REQUESTED"]);
      expect((await security(ana)).pendingAddress).toBeNull();
    });

    it("RF-NUC-176 (servidor lento): si el correo puede haber salido, su enlace vale y no se manda otro", async () => {
      const ana = await h.createPerson("Ana");
      accepted(await verify(ana));
      const tokens = interceptSend(async () => Promise.reject(new MailError("TIMEOUT", true, true)));
      const now = new Date();
      expect(await deliver(now)).toMatchObject({ sent: 1 });
      await deliver(new Date(now.getTime() + HOUR));
      expect(tokens).toHaveLength(1);
      expect((await confirm(ana, tokens[0] ?? "")).status).toBe(200);
    });

    it("RF-NUC-177 (carrera): lo que se sustituye o anula mientras se envía no vuelve, salga bien o mal el envío", async () => {
      for (const outcome of ["bien", "reintentable", "definitivo"] as const) {
        await db().deleteFrom("core_account_email").execute();
        await db().deleteFrom("core_rate_limit").execute();
        const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
        const next = freshAddress();
        accepted(await change(ana, freshAddress()));
        accepted(await change(eva, freshAddress()));
        await db().deleteFrom("core_account_email").where("kind", "=", "NOTICE_REQUESTED").execute();
        let count = 0;
        const tokens = interceptSend(async () => {
          count += 1;
          // Ana pide otra dirección con el primero en vuelo; Eva cambia su contraseña con el suyo.
          if (count === 1) accepted(await change(ana, next));
          if (count === 2) await h.as(eva).ok("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
          if (outcome !== "bien" && count <= 2) throw new MailError("RECIPIENT_REJECTED", outcome === "reintentable");
        });
        // Fija el instante: lo que se pida durante el pase espera al siguiente.
        const now = new Date();
        await deliver(now);
        expect(count, outcome).toBe(2);
        expect(await rowsOf(eva), outcome).toEqual([]);
        const row = (await rowsOf(ana)).find((item) => item.kind === "CHANGE");
        expect(row, outcome).toMatchObject({ address: next, attempts: 0, tokenHash: null });
        for (const [index, person] of [ana, eva].entries()) invalid(await confirm(person, tokens[index] ?? ""));
        await deliver(new Date(Date.now() + 1000));
        expect((await confirm(ana, tokens[2] ?? "")).json, outcome).toEqual({ email: next, changed: true });
        configureMail({ ...real, enqueue: async () => null });
      }
    });

    it("RF-NUC-176 (dos procesos): dos pases a la vez envían un solo correo, y lo reservado por uno que murió se retoma con otro enlace", async () => {
      const ana = await h.createPerson("Ana");
      accepted(await verify(ana));
      const now = new Date();
      const results = await Promise.all([deliver(now), deliver(now), deliver(now)]);
      expect(results.reduce((sum, result) => sum + result.sent, 0)).toBe(1);
      const first = tokenIn(onlyMail(ana.email));

      // Murió después de enviar y antes de anotarlo: la reserva vence.
      await db().updateTable("core_account_email").set({ nextAttemptAt: new Date(now.getTime() + 5 * 60_000) }).where("userId", "=", ana.id).execute();
      expect(await deliver(new Date(now.getTime() + 60_000))).toMatchObject({ sent: 0 });
      expect(await deliver(new Date(now.getTime() + 5 * 60_000))).toMatchObject({ sent: 1 });
      invalid(await confirm(ana, first));
      expect((await confirm(ana, tokenIn(mailsTo(ana.email)[1] as ReceivedMail))).status).toBe(200);
    });

    it("RF-NUC-176: se envía sin ninguna cuenta bloqueada, y no a una dirección que ya no es la suya", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      accepted(await verify(ana));
      let free = false;
      interceptSend(async () => {
        await db().transaction().execute(async (trx) => {
          await trx.selectFrom("core_user").select("id").where("id", "=", ana.id).forUpdate().noWait().executeTakeFirstOrThrow();
          expect((await lockUser(trx, ana.id))?.id).toBe(ana.id);
          free = true;
        });
      });
      await deliver();
      expect(free).toBe(true);

      accepted(await verify(eva));
      await db().updateTable("core_user").set({ email: freshAddress() }).where("id", "=", eva.id).execute();
      expect(await deliver()).toMatchObject({ sent: 0, skipped: 1 });
      expect(await rowsOf(eva)).toEqual([]);
    });

    it("RF-NUC-176, RF-NUC-177 (limpieza): se borra lo caducado, que ya ni figura como pendiente ni se envía", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      accepted(await change(ana, freshAddress()));
      accepted(await change(eva, freshAddress()));
      await db().updateTable("core_account_email").set({ expiresAt: new Date(Date.now() - 1000) }).where("userId", "=", ana.id).execute();
      expect((await security(ana)).pendingAddress).toBeNull();
      expect(await deliver()).toMatchObject({ sent: 2 });
      expect(mailsTo(ana.email)).toEqual([]);
      expect(await runCleanup(new Date())).toMatchObject({ accountEmails: 2 });
      expect(await rowsOf(ana)).toEqual([]);
      expect(await kindsOf(eva)).toEqual(["CHANGE"]);
    });

    // La orden cierra la conexión con la base de datos: va la última.
    it("RF-NUC-177 (consola): `user set-email` cambia el correo, dice cuál es el paso siguiente y rechaza lo que no entiende", async () => {
      const [ana, eva] = [await h.createPerson("Ana"), await h.createPerson("Eva")];
      const next = freshAddress();
      const run = async (...argv: string[]) => {
        const out: string[] = [];
        const spies = (["log", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void out.push(args.join(" "))));
        try {
          return { code: await userCommand(["set-email", ...argv]), text: out.join("\n") };
        } finally {
          for (const spy of spies) spy.mockRestore();
        }
      };
      expect(await run(ana.email, eva.email)).toMatchObject({ code: 1, text: expect.stringContaining("Ya hay otra cuenta") as string });
      expect((await run(freshAddress("nadie"), next)).code).toBe(1);
      for (const argv of [[], [ana.email], [ana.email, "no-es-un-correo"], [ana.email, ana.email.toUpperCase()], [ana.email, next, "de-mas"]]) expect((await run(...argv)).code).toBe(3);
      expect((await userRow(ana)).email).toBe(ana.email);
      expect(await run(` ${ana.email.toUpperCase()} `, next.toUpperCase())).toMatchObject({ code: 0, text: expect.stringContaining(`fogarr user reset-password ${next}`) as string });
      expect(await userRow(ana)).toMatchObject({ email: next, emailVerified: false });
    });
  });
});
