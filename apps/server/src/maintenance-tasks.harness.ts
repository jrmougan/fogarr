import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import type { EventDelivery, HouseholdContext } from "@/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import { loadHouseholdContext } from "@/core/households";
import { createTranslatorFactory, type Translate } from "@/core/i18n";
import { integrationDb, useFreshDatabase } from "@/core/testing/integration";
import { seedExpenses } from "@/modules/expenses/seed";
import { seedMaintenance } from "@/modules/maintenance/seed";
import { moduleMessages } from "@/modules/messages";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap } from "./bootstrap";

// Lo común de las pruebas de tareas de Mantenimiento: la aplicación entera sobre una base de datos
// nueva, con la cola parada, así que cada evento se queda en `core_event_outbox` hasta que la
// prueba lo entrega (`deliver`). No simula nada.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";

export interface Reply {
  status: number;
  // oxlint-disable-next-line typescript/no-explicit-any -- respuesta JSON libre de una prueba
  json: any;
  text: string;
}
export interface User {
  id: string;
  name: string;
  send(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<Reply>;
}
export interface Home {
  id: string;
  propertyId: string;
  /** Miembros: Ana (OWNER), Berta (ADMIN), Carlos (MEMBER) y Eva (LIMITED). */
  ana: string;
  berta: string;
  carlos: string;
  eva: string;
  /** Ruta de Mantenimiento de este hogar. */
  M(rest: string): string;
}
interface OutboxRow {
  id: string;
  event: string;
  payload: unknown;
  actorKind: string;
  actorMemberId: string | null;
  occurredAt: Date;
}

export async function startTasksHarness(prefix: string) {
  const database = await useFreshDatabase(prefix);
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-tasks-"));
  const deps = await bootstrap(
    registry,
    loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_PUSH: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
  );
  await seedMaintenance({ db: integrationDb() } as Parameters<typeof seedMaintenance>[0]);
  await seedExpenses({ db: integrationDb() } as Parameters<typeof seedExpenses>[0]);
  const app = createApp(deps);
  const t: Translate = (await createTranslatorFactory(moduleMessages))("es");
  let ipCounter = 0;

  async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const withBody = body !== undefined && method !== "GET";
    const response = await app.request(url, {
      method,
      headers: { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}`, origin: ORIGIN, ...(withBody ? { "content-type": "application/json" } : {}), ...headers },
      ...(withBody ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    return { status: response.status, json: text ? JSON.parse(text) : null, text };
  }

  async function openSession(email: string): Promise<string> {
    const response = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `203.0.113.${(ipCounter += 1) % 250}` },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`));
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return cookie.split(";")[0] as string;
  }
  const userOf = (id: string, name: string, cookie: string): User => ({ id, name, send: (method, url, body, headers = {}) => call(method, url, body ?? {}, { cookie, ...headers }) });

  const setup = await call("POST", "/api/v1/setup", { name: "Ana", email: "ana@fogarr.test", password: PASSWORD, household: { name: "Casa", timezone: "Europe/Madrid", currency: "EUR", locale: "es" } });
  expect(setup.status, setup.text).toBe(201);
  const ana = userOf(String(setup.json.userId), "Ana", await openSession("ana@fogarr.test"));
  const passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";

  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return userOf(id, name, await openSession(email));
  }
  const [berta, carlos, eva] = [await createUser("Berta"), await createUser("Carlos"), await createUser("Eva")];

  let joinTick = 0;
  async function join(householdId: string, user: User | null, role: MemberRole, displayName = user?.name ?? "Sin cuenta"): Promise<string> {
    const id = createId();
    joinTick += 1;
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user?.id ?? null, displayName, role, joinedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, joinTick)) }).execute();
    return id;
  }

  /** Hogar nuevo con sus cuatro miembros; la vivienda por defecto la crea el propio alta. */
  async function newHome(): Promise<Home> {
    const created = await ana.send("POST", "/api/v1/households", { name: `Hogar ${createId()}`, type: "HOME", timezone: "Europe/Madrid" });
    expect(created.status, created.text).toBe(201);
    const id = String(created.json.id);
    const owner = await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", id).executeTakeFirstOrThrow();
    const property = await integrationDb().selectFrom("maintenance_property").select("id").where("householdId", "=", id).executeTakeFirstOrThrow();
    return {
      id,
      propertyId: property.id,
      ana: owner.id,
      berta: await join(id, berta, "ADMIN"),
      carlos: await join(id, carlos, "MEMBER"),
      eva: await join(id, eva, "LIMITED"),
      M: (rest) => `/api/v1/households/${id}/maintenance${rest}`,
    };
  }

  async function contextOf(user: User, home: Pick<Home, "id">, now: Date = new Date()): Promise<HouseholdContext> {
    return (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, home.id, { descriptors: registry.descriptors, disabledModules: [], now })).ctx;
  }

  async function newAsset(home: Home, name: string, extra: Record<string, unknown> = {}): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("maintenance_asset").values({ id, householdId: home.id, propertyId: home.propertyId, name, searchText: name.toLowerCase(), ...extra }).execute();
    return id;
  }

  const outbox = (home: Pick<Home, "id">): Promise<OutboxRow[]> =>
    integrationDb()
      .selectFrom("core_event_outbox")
      .select(["id", "event", "payload", "actorKind", "actorMemberId", "occurredAt"])
      .where("householdId", "=", home.id)
      .where("consumer", "=", "maintenance")
      .orderBy("createdAt")
      .orderBy("id")
      .execute();

  /** Entrega un evento a Mantenimiento como lo hace la cola, tantas veces como se llame. */
  async function deliverRow(home: Pick<Home, "id">, row: OutboxRow, now: Date = new Date()): Promise<void> {
    const subscription = registry.manifests.find((manifest) => manifest.descriptor.id === "maintenance")?.consumes?.find((item) => item.event === row.event);
    if (!subscription) throw new Error(`Mantenimiento no consume ${row.event}`);
    const delivery: EventDelivery = {
      id: row.id,
      event: row.event,
      householdId: home.id,
      payload: row.payload,
      actor: { kind: row.actorKind as EventDelivery["actor"]["kind"], memberId: row.actorMemberId },
      occurredAt: row.occurredAt,
      db: tenantDb(integrationDb(), home.id),
      now,
    };
    await (await subscription.handler())(delivery);
  }

  /** Entrega y retira todo lo pendiente del hogar. */
  async function deliver(home: Pick<Home, "id">, now?: Date): Promise<number> {
    const rows = await outbox(home);
    for (const row of rows) await deliverRow(home, row, now);
    if (rows.length > 0) await integrationDb().deleteFrom("core_event_outbox").where("id", "in", rows.map((row) => row.id)).execute();
    return rows.length;
  }

  const db = integrationDb;
  return {
    app,
    t,
    ana,
    berta,
    carlos,
    eva,
    join,
    newHome,
    newAsset,
    contextOf,
    outbox,
    deliver,
    deliverRow,
    source: (home: Pick<Home, "id">, now: Date = new Date()) => ({ householdId: home.id, db: tenantDb(integrationDb(), home.id), actor: { kind: "system" as const, memberId: null }, now }),
    taskRow: (id: string) => db().selectFrom("maintenance_task").selectAll().where("id", "=", id).executeTakeFirstOrThrow(),
    interventions: (taskId: string) => db().selectFrom("maintenance_intervention").selectAll().where("taskId", "=", taskId).orderBy("taskOccurrenceSeq").execute(),
    /** Recordatorios de una tarea, por ocurrencia, con sus asignados. */
    reminders: async (taskId: string) => {
      const rows = await db().selectFrom("core_reminder").selectAll().where("refModule", "=", "maintenance").where("refType", "=", "task").where("refId", "=", taskId).orderBy("createdAt").orderBy("dedupeKey").execute();
      const assignees = await db().selectFrom("core_reminder_assignee").selectAll().where("reminderId", "in", rows.length > 0 ? rows.map((row) => row.id) : [""]).execute();
      return rows.map((row) => ({ ...row, seq: Number(row.dedupeKey?.split(":").at(-1)), assignees: assignees.filter((item) => item.reminderId === row.id).map((item) => item.memberId) }));
    },
    turnOf: async (taskId: string) => (await db().selectFrom("core_rotation").select("currentMemberId").where("refId", "=", taskId).executeTakeFirst())?.currentMemberId ?? null,
    notices: (home: Pick<Home, "id">, type: string) => db().selectFrom("core_notification").selectAll().where("householdId", "=", home.id).where("type", "=", type).orderBy("recipientMemberId").execute(),
    activity: (home: Pick<Home, "id">, event: string) => db().selectFrom("core_activity").selectAll().where("householdId", "=", home.id).where("event", "=", event).orderBy("createdAt").execute(),
    stop: async () => {
      await deps.jobs.stop();
      await database.drop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
export type TasksHarness = Awaited<ReturnType<typeof startTasksHarness>>;
