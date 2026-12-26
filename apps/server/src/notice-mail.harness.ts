import { expect } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { hashPassword } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { loadHouseholdContext } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";
import { configurePush, createExpoPushProvider, notify, type FetchLike, type NotifyInput } from "@/core/notifications";
import { integrationDb, useFreshDatabase } from "@/core/testing/integration";
import { startFakeSmtp } from "@/core/testing/smtp";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap } from "./bootstrap";

// Lo común de las pruebas de preferencias y de avisos por correo: el arranque de verdad sobre una
// base de datos nueva, con la cola parada, un servidor SMTP falso y un servicio push falso.

const ORIGIN = "https://fogarr.test";
export const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
export const MINUTE = 60_000;

export interface Reply {
  status: number;
  // oxlint-disable-next-line typescript/no-explicit-any -- respuesta JSON libre de una prueba
  json: any;
  text: string;
}
export interface Person {
  id: string;
  name: string;
  email: string;
  send(method: string, url: string, body?: unknown, bearer?: string): Promise<Reply>;
}
export interface Home {
  id: string;
  name: string;
  /** Miembro de cada persona, por su id de usuario. */
  members: Map<string, string>;
}

export async function startNoticeMailHarness(prefix: string, extraEnv: Record<string, string> = {}) {
  const database = await useFreshDatabase(prefix);
  const smtp = await startFakeSmtp();
  const deps = await bootstrap(
    registry,
    loadEnv({
      DATABASE_URL: database.url,
      FOGARR_URL: ORIGIN,
      FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
      FOGARR_WORKER: "off",
      FOGARR_TRUST_PROXY: "true",
      FOGARR_SMTP_URL: `smtp://127.0.0.1:${smtp.port}`,
      FOGARR_SMTP_TLS: "off",
      FOGARR_MAIL_FROM: "fogarr <fogarr@fogarr.test>",
      ...extraEnv,
    }),
  );
  const app = createApp(deps);
  const passwordHash = await hashPassword(PASSWORD);
  const db = integrationDb;
  let counter = 0;

  let pushes: string[] = [];
  const fakeFetch: FetchLike = async (_url, init) => {
    const messages = JSON.parse(String(init.body)) as { to: string }[];
    pushes.push(...messages.map((message) => message.to));
    return new Response(JSON.stringify({ data: messages.map(() => ({ status: "ok", id: createId() })) }), { status: 200, headers: { "content-type": "application/json" } });
  };
  configurePush({ mode: "expo", provider: createExpoPushProvider({ fetch: fakeFetch }), translator: () => (key) => key, kickDelaysMs: [] });

  const freshIp = () => `10.${Math.floor((counter += 1) / 60_000) % 250}.${Math.floor(counter / 250) % 250}.${counter % 250}`;

  async function call(method: string, url: string, body: unknown, auth: Record<string, string>): Promise<Reply> {
    const withBody = body !== undefined && method !== "GET";
    const response = await app.request(url, { method, headers: { "x-forwarded-for": freshIp(), ...(withBody ? { "content-type": "application/json" } : {}), ...auth }, ...(withBody ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    return { status: response.status, json: text ? JSON.parse(text) : null, text };
  }

  async function person(name: string, options: { locale?: string } = {}): Promise<Person> {
    const id = createId();
    const email = `${name.toLowerCase()}-${id}@fogarr.test`;
    await db().insertInto("core_user").values({ id, name, email, locale: options.locale ?? "es" }).execute();
    await db().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    const signIn = await app.request("/api/auth/sign-in/email", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": freshIp() }, body: JSON.stringify({ email, password: PASSWORD }) });
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`))?.split(";")[0] ?? "";
    return { id, name, email, send: (method, url, body, bearer) => call(method, url, body, bearer ? { authorization: `Bearer ${bearer}` } : { origin: ORIGIN, cookie }) };
  }

  /** Hogar creado por la API por la primera persona; las demás entran directamente. */
  async function home(name: string, owner: Person, others: readonly [Person, MemberRole][] = []): Promise<Home> {
    const created = await owner.send("POST", "/api/v1/households", { name, type: "HOME", timezone: "Europe/Madrid" });
    expect(created.status, created.text).toBe(201);
    const id = String(created.json.id);
    for (const [other, role] of others) await db().insertInto("core_member").values({ id: createId(), householdId: id, userId: other.id, displayName: other.name, role }).execute();
    const rows = await db().selectFrom("core_member").select(["id", "userId"]).where("householdId", "=", id).execute();
    return { id, name, members: new Map(rows.map((row) => [row.userId ?? "", row.id])) };
  }
  const memberOf = (where: Home, who: Person) => where.members.get(who.id) as string;

  /** Le pone un dispositivo con avisos activados. */
  async function phone(who: Person): Promise<string> {
    const token = `ExponentPushToken[${createId()}]`;
    await db().insertInto("core_device").values({ id: createId(), userId: who.id, name: "Móvil", platform: "ANDROID", appVersion: "1.0.0", apiRevision: 48, accessTokenHash: createId(), accessTokenExpiresAt: new Date(), refreshTokenHash: createId(), pushToken: token, pushProvider: "EXPO", pushTokenUpdatedAt: new Date() }).execute();
    return token;
  }

  async function contextOf(who: Person, householdId: string, now = new Date()): Promise<HouseholdContext> {
    return (await loadHouseholdContext({ kind: "user", userId: who.id, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [], now })).ctx;
  }

  /** La lista con la que nace el hogar: un aviso de una que no existe no lo ve nadie. */
  const listOf = async (where: Pick<Home, "id">): Promise<string> => (await db().selectFrom("lists_list").select("id").where("householdId", "=", where.id).executeTakeFirstOrThrow()).id;

  /** Un aviso de Listas, o el que se diga, a unos miembros. */
  async function notice(from: Person, where: Home, to: readonly Person[], input: Partial<NotifyInput> = {}, now = new Date()): Promise<void> {
    await notify(await contextOf(from, where.id, now), {
      type: "lists.list.shared",
      titleKey: "core.notifications.reminderDue.title",
      bodyKey: "core.notifications.memberJoined.body",
      params: { title: "Compra del sábado", name: { member: memberOf(where, from) } },
      ref: { moduleId: "lists", entityType: "list", entityId: await listOf(where) },
      recipients: to.map((who) => memberOf(where, who)),
      ...input,
    });
  }

  const prefer = (who: Person, householdId: string, body: Record<string, unknown>) => who.send("PUT", "/api/v1/me/notification-preferences", { householdId, ...body });
  const rowsOf = (where: Home, who?: Person) =>
    db()
      .selectFrom("core_notification")
      .selectAll()
      .where("householdId", "=", where.id)
      .$if(who !== undefined, (query) => query.where("recipientMemberId", "=", memberOf(where, who as Person)))
      .orderBy("createdAt")
      .orderBy("id")
      .execute();

  return {
    db,
    smtp,
    app,
    person,
    home,
    memberOf,
    listOf,
    phone,
    contextOf,
    notice,
    prefer,
    rowsOf,
    pushes: () => pushes,
    mailsTo: (who: Person) => smtp.mails.filter((mail) => mail.to.includes(who.email)),
    /** Nada pendiente de otra prueba: una entrega procesa toda la instancia. */
    async reset() {
      pushes = [];
      smtp.mails.length = 0;
      smtp.connections = 0;
      smtp.reply = () => null;
      await db().updateTable("core_notification").set({ pushStatus: "SKIPPED", emailStatus: "SKIPPED", chatStatus: "SKIPPED" }).execute();
      await db().deleteFrom("core_reminder").execute();
    },
    async stop() {
      configurePush({});
      await deps.jobs.stop();
      await smtp.close();
      await database.drop();
    },
  };
}
export type NoticeMailHarness = Awaited<ReturnType<typeof startNoticeMailHarness>>;
