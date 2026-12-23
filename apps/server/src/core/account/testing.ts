// Arnés de las pruebas de integración de la cuenta (`src/account-*.int.test.ts` y
// `src/api-keys-readonly.int.test.ts`): personas con su hogar personal, sesiones, dispositivos y claves
// de API reales contra la aplicación en memoria. Solo lo importan las pruebas.
import { sql } from "kysely";
import { createId } from "@fogarr/core/lib/ids";
import type { MemberRole } from "@fogarr/core/kernel";
import { integrationDb } from "@/core/testing/integration";

export const ORIGIN = "https://fogarr.test";
export const PASSWORD = "contraseña-larga-de-prueba";
export const NEW_PASSWORD = "otra-contraseña-distinta";
const SESSION = "__Secure-fogarr_session";

export interface Reply {
  status: number;
  // oxlint-disable-next-line typescript/no-explicit-any
  json: any;
  text: string;
  headers: Headers;
}
export interface CallOptions {
  cookie?: string;
  bearer?: string;
  ip?: string;
  headers?: Record<string, string>;
}
export interface Person {
  id: string;
  name: string;
  email: string;
  cookie: string;
}

async function tableNames(): Promise<string[]> {
  const { rows } = await sql<{ name: string }>`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`.execute(integrationDb());
  return rows.map((row) => row.name);
}

/** Contenido de las tablas que cumplan el filtro, como texto: cualquier columna de cualquier tipo. */
export async function dumpTables(keep: (table: string) => boolean): Promise<Record<string, string[]>> {
  const result: Record<string, string[]> = {};
  for (const name of (await tableNames()).filter(keep)) {
    const content = await sql<{ line: string }>`select to_jsonb(t)::text as line from ${sql.id(name)} t order by 1`.execute(integrationDb());
    result[name] = content.rows.map((row) => row.line);
  }
  return result;
}

/** `tabla.columna` de CUALQUIER tabla y tipo en la que aparezca ese texto. */
export async function tracesOf(needle: string): Promise<string[]> {
  const found = new Set<string>();
  for (const name of await tableNames()) {
    const { rows } = await sql<{ column: string }>`select distinct e.key as "column" from ${sql.id(name)} t, jsonb_each_text(to_jsonb(t)) e where strpos(e.value, ${needle}) > 0`.execute(integrationDb());
    for (const { column } of rows) found.add(`${name}.${column}`);
  }
  return [...found].sort();
}

/** Hace fallar toda inserción nueva en `core_notification` mientras dura `run`. */
export async function withFailingNotifications(run: () => Promise<void>): Promise<void> {
  await sql`alter table "core_notification" add constraint "prueba_sin_avisos" check (false) not valid`.execute(integrationDb());
  try {
    await run();
  } finally {
    await sql`alter table "core_notification" drop constraint "prueba_sin_avisos"`.execute(integrationDb());
  }
}

type App = { request(url: string, init?: RequestInit): Response | Promise<Response> };

export function createAccountHarness(app: () => App) {
  let counter = 0;
  /** Una IP por llamada, para que una prueba no gaste el cupo de otra. */
  const freshIp = () => {
    counter += 1;
    return `10.${Math.floor(counter / 62500) % 250}.${Math.floor(counter / 250) % 250}.${counter % 250}`;
  };

  async function call(method: string, url: string, body?: unknown, options: CallOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": options.ip ?? freshIp(), ...options.headers };
    if (options.bearer === undefined) headers["origin"] = ORIGIN;
    else headers["authorization"] = `Bearer ${options.bearer}`;
    if (options.cookie) headers["cookie"] = options.cookie;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await app().request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers };
  }

  async function ok(method: string, url: string, body?: unknown, options: CallOptions = {}): Promise<Reply> {
    const reply = await call(method, url, body, options);
    if (reply.status >= 300) throw new Error(`${method} ${url}: ${reply.status} ${reply.text}`);
    return reply;
  }

  async function openSession(email: string, options: CallOptions & { password?: string } = {}): Promise<string> {
    const reply = await ok("POST", "/api/auth/sign-in/email", { email, password: options.password ?? PASSWORD }, options);
    const cookie = reply.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`));
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return cookie.split(";")[0] as string;
  }

  /** Una cuenta creada por el registro (con su hogar personal) y con la sesión abierta. */
  async function createPerson(name: string, options: { email?: string } = {}): Promise<Person> {
    counter += 1;
    const email = options.email ?? `${name.toLowerCase()}-${counter}@cuenta.test`;
    await ok("POST", "/api/v1/register", { name, email, password: PASSWORD, locale: "es" });
    const { id } = await integrationDb().selectFrom("core_user").select("id").where("email", "=", email).executeTakeFirstOrThrow();
    return { id, name, email, cookie: await openSession(email) };
  }

  /** Deja la cuenta como si solo entrara por SSO. */
  async function makeSsoOnly(person: Person): Promise<void> {
    await integrationDb().updateTable("core_account").set({ providerId: "oidc", password: null }).where("userId", "=", person.id).execute();
  }

  const as = (person: Pick<Person, "cookie">) => ({
    get: (url: string) => call("GET", url, undefined, { cookie: person.cookie }),
    send: (method: string, url: string, body: unknown = {}, headers: Record<string, string> = {}) => call(method, url, body, { cookie: person.cookie, headers }),
    ok: (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => ok(method, url, body, { cookie: person.cookie, headers }),
  });

  async function createHousehold(owner: Person, name: string, type = "HOME"): Promise<string> {
    return String((await as(owner).ok("POST", "/api/v1/households", { name, type })).json.id);
  }
  /** Mete a alguien en un hogar directamente en la base de datos, como lo dejaría una invitación. */
  async function join(householdId: string, person: Person, role: MemberRole = "MEMBER"): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: person.id, displayName: person.name, role }).execute();
    return id;
  }
  const memberId = async (householdId: string, person: Person) =>
    (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", householdId).where("userId", "=", person.id).executeTakeFirstOrThrow()).id;
  const personalHousehold = async (person: Person) =>
    (
      await integrationDb()
        .selectFrom("core_member as m")
        .innerJoin("core_household as h", "h.id", "m.householdId")
        .select(["h.id as householdId", "m.id as memberId"])
        .where("m.userId", "=", person.id)
        .where("h.type", "=", "PERSONAL")
        .executeTakeFirstOrThrow()
    );

  async function pair(person: Person, name = "Móvil"): Promise<{ deviceId: string; accessToken: string; refreshToken: string }> {
    const { code } = (await as(person).ok("POST", "/api/v1/devices/pairings", {})).json;
    return (await ok("POST", "/api/v1/devices/token", { grant: "pairing_code", code, device: { name, platform: "ANDROID" } })).json;
  }
  const refresh = (refreshToken: string) => call("POST", "/api/v1/devices/token", { grant: "refresh_token", refreshToken });
  async function createKey(person: Person, body: Record<string, unknown> = {}): Promise<{ id: string; key: string }> {
    return (await as(person).ok("POST", "/api/v1/me/api-keys", { name: "Script", ...body })).json;
  }
  const eventsOf = (userId: string) => integrationDb().selectFrom("core_security_event").selectAll().where("userId", "=", userId).orderBy("createdAt").orderBy("id").execute();

  return { call, ok, openSession, createPerson, makeSsoOnly, as, createHousehold, join, memberId, personalHousehold, pair, refresh, createKey, eventsOf };
}
