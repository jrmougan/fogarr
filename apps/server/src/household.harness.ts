import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { integrationDb, useFreshDatabase } from "@/core/testing/integration";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap } from "./bootstrap";

// Arranque real y personas de las pruebas del ciclo de vida del hogar (RF-NUC-26, 28, 33 y 35).

const ORIGIN = "https://fogarr.test";
export const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";

export interface Reply {
  status: number;
  json: Record<string, unknown>;
  text: string;
  /** `CÓDIGO` del error, si lo es. */
  code: unknown;
}

export interface Person {
  id: string;
  name: string;
  email: string;
  cookie: string;
  personal: string;
  send(method: string, url: string, body?: unknown): Promise<Reply>;
}

export const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

export async function startHouseholdServer(prefix: string, extraEnv: Record<string, string> = {}) {
  const database = await useFreshDatabase(prefix);
  const dataDir = mkdtempSync(path.join(tmpdir(), `${prefix}-`));
  const deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_PUSH: "off",
        FOGARR_DATA_DIR: dataDir,
        ...extraEnv,
      }),
    );
  const app = createApp(deps);
  let ip = 0;

  async function call(method: string, url: string, body?: unknown, options: { cookie?: string; authorization?: string } = {}): Promise<Reply & { cookies: string[] }> {
    ip += 1;
    const response = await app.request(url, {
      method,
      headers: {
        origin: ORIGIN,
        "x-forwarded-for": `10.1.${Math.floor(ip / 250)}.${ip % 250}`,
        ...(options.cookie ? { cookie: options.cookie } : {}),
        ...(options.authorization ? { authorization: options.authorization } : {}),
        ...(method === "GET" ? {} : { "content-type": "application/json" }),
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
    });
    const text = await response.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Sin cuerpo JSON.
    }
    return { status: response.status, json, text, code: json["code"], cookies: response.headers.getSetCookie() };
  }

  async function signIn(email: string): Promise<string> {
    const reply = await call("POST", "/api/auth/sign-in/email", { email, password: PASSWORD });
    expect(reply.status, reply.text).toBe(200);
    return String(reply.cookies.find((value) => value.startsWith(`${SESSION}=`))).split(";")[0] as string;
  }

  const setup = await call("POST", "/api/v1/setup", { name: "Admin", email: "admin@fogarr.test", password: PASSWORD, household: { name: "Primera", timezone: "Europe/Madrid", currency: "EUR", locale: "es" } });
  expect(setup.status, setup.text).toBe(201);
  const { password: passwordHash } = await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow();
  await seedExpenses({ db: integrationDb() } as Parameters<typeof seedExpenses>[0]);

  let count = 0;
  /** Cuenta con sesión y su hogar personal. */
  async function person(name: string): Promise<Person> {
    const id = createId();
    const personal = createId();
    const email = `${name.toLowerCase()}-${(count += 1)}@fogarr.test`;
    const db = integrationDb();
    await db.insertInto("core_user").values({ id, name, email }).execute();
    await db.insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    await db.insertInto("core_household").values({ id: personal, name: "Personal", type: "PERSONAL", timezone: "Europe/Madrid", createdByUserId: id }).execute();
    await db.insertInto("core_member").values({ id: createId(), householdId: personal, userId: id, displayName: name, role: "OWNER" }).execute();
    const cookie = await signIn(email);
    return { id, name, email, cookie, personal, send: (method, url, body) => call(method, url, body, { cookie }) };
  }

  async function household(owner: Person, name: string, type: "HOME" | "GROUP" = "HOME"): Promise<string> {
    const reply = await owner.send("POST", "/api/v1/households", { name, type });
    expect(reply.status, reply.text).toBe(201);
    return String(reply.json["id"]);
  }

  async function join(householdId: string, user: Person | null, role: MemberRole, name = user?.name ?? "Peque"): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user?.id ?? null, displayName: name, role }).execute();
    return id;
  }

  const member = (id: string) => integrationDb().selectFrom("core_member").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const memberOf = (householdId: string, user: Person) =>
    integrationDb().selectFrom("core_member").selectAll().where("householdId", "=", householdId).where("userId", "=", user.id).executeTakeFirst();
  /** Actividad de un evento en el hogar, de la más antigua a la más nueva. */
  const activity = (householdId: string, event: string) =>
    integrationDb().selectFrom("core_activity").selectAll().where("householdId", "=", householdId).where("event", "=", event).orderBy("createdAt").orderBy("id").execute();

  return {
    app, call, deps, dataDir, person, household, join, member, memberOf, activity,
    forgetRateLimits: () => integrationDb().deleteFrom("core_rate_limit").execute(),
    async stop() {
      await deps.jobs.stop();
      await database.drop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
export type HouseholdServer = Awaited<ReturnType<typeof startHouseholdServer>>;
