import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contract } from "@fogarr/api/contract";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Eventos del núcleo y registro de actividad de extremo a extremo contra PostgreSQL REAL: el
// arranque de verdad (`bootstrap` + `createApp`, con Better Auth) sobre una base de datos
// recién creada. Cada escritura del núcleo se hace por la API y se mira qué queda en
// `core_activity` y qué devuelve `GET …/activity`.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
}

interface Entry {
  id: string;
  event: string;
  module: string;
  actorKind: string;
  actor: { memberId: string; displayName: string } | null;
  summary: string;
  ref: { moduleId: string; entityType: string; entityId: string } | null;
  changes: Record<string, { from: unknown; to: unknown }> | null;
  createdAt: string;
}

describe.skipIf(!integrationDatabaseAvailable())("eventos del núcleo y actividad del hogar (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-activity-"));

  async function call(method: string, url: string, body?: unknown, cookie?: string): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}`, origin: ORIGIN };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (cookie) headers["cookie"] = cookie;
    const response = await app.request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text };
  }

  interface User {
    id: string;
    cookie: string;
    get(url: string): Promise<Reply>;
    send(method: string, url: string, body?: unknown): Promise<Reply>;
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

  const userOf = (id: string, cookie: string): User => ({
    id,
    cookie,
    get: (url) => call("GET", url, undefined, cookie),
    send: (method, url, body = {}) => call(method, url, body, cookie),
  });

  let passwordHash = "";
  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return userOf(id, await openSession(email));
  }

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;
  const rowsOf = (householdId: string) =>
    integrationDb().selectFrom("core_activity").selectAll().where("householdId", "=", householdId).orderBy("createdAt").orderBy("id").execute();
  const eventsOf = async (householdId: string) => (await rowsOf(householdId)).map((row) => row.event);
  const memberOf = async (householdId: string, userId: string) =>
    (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", householdId).where("userId", "=", userId).executeTakeFirstOrThrow()).id;
  async function activity(user: User, householdId: string, query = ""): Promise<{ items: Entry[]; nextCursor: string | null }> {
    const reply = await user.get(H(householdId, `/activity${query}`));
    expect(reply.status, reply.text).toBe(200);
    return reply.json as unknown as { items: Entry[]; nextCursor: string | null };
  }

  let ana: User;
  let berta: User;
  let carlos: User;
  let casaA = "";
  let casaB = "";
  let personalA = "";
  let anaMember = "";
  /** Tokens y secretos que han existido durante la prueba: no pueden aparecer en ningún registro. */
  const secrets: string[] = [PASSWORD];

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_activity");
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
      }),
    );
    app = createApp(deps);

    const setup = await call("POST", "/api/v1/setup", {
      name: "Ana",
      email: "ana@fogarr.test",
      password: PASSWORD,
      household: { name: "Casa A", timezone: "Europe/Madrid", currency: "EUR", locale: "es" },
    });
    expect(setup.status, setup.text).toBe(201);
    casaA = String(setup.json?.["householdId"]);
    personalA = String(setup.json?.["personalHouseholdId"]);
    ana = userOf(String(setup.json?.["userId"]), await openSession("ana@fogarr.test"));
    anaMember = await memberOf(casaA, ana.id);
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    secrets.push(passwordHash, ana.cookie.split("=")[1] ?? "");
    [berta, carlos] = (await Promise.all(["Berta", "Carlos"].map(createUser))) as [User, User];
    const created = await berta.send("POST", "/api/v1/households", { name: "Casa B", type: "HOME" });
    expect(created.status, created.text).toBe(201);
    casaB = String(created.json?.["id"]);
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("RF-NUC-21, RF-NUC-113 (alta del hogar): el asistente y crear un hogar emiten `core.household.created`, con su propietario como actor; Listas anota su lista «Compra» (RF-LIS-06)", async () => {
    expect(await eventsOf(casaA)).toEqual(["core.household.created", "core.member.joined", "lists.list.created"]);
    expect(await eventsOf(personalA)).toEqual(["core.household.created", "core.member.joined", "lists.list.created"]);
    const [createdA, joinedA] = await rowsOf(casaA);
    expect(createdA).toMatchObject({ actorMemberId: anaMember, actorKind: "user", refModule: "core", refType: "household", refId: casaA });
    expect(joinedA).toMatchObject({ actorMemberId: anaMember, refType: "member", refId: anaMember });

    const bertaMember = await memberOf(casaB, berta.id);
    const list = await integrationDb().selectFrom("lists_list").select("id").where("householdId", "=", casaB).executeTakeFirstOrThrow();
    expect((await rowsOf(casaB)).map((row) => [row.event, row.actorMemberId, row.refId])).toEqual([
      ["core.household.created", bertaMember, casaB],
      ["lists.list.created", bertaMember, list.id],
    ]);
  });

  it("RF-NUC-110, RF-NUC-113 (sin exportaciones), RF-NUC-34 (evento), RF-NUC-57 (evento): ajustes, estado, miembros, roles, invitaciones y módulos quedan registrados con actor, entidad y resumen traducido", async () => {
    const before = (await rowsOf(casaA)).length;
    expect((await ana.send("PATCH", H(casaA), { name: "Casa Azul", icon: "🏠" })).status).toBe(200);
    const managed = await ana.send("POST", H(casaA, "/members"), { displayName: "Abuelo" });
    expect(managed.status, managed.text).toBe(201);
    const abuelo = String(managed.json?.["id"]);
    const invited = await ana.send("POST", H(casaA, "/invites"), { expiresAt: new Date(Date.now() + 86_400_000).toISOString(), maxUses: 2 });
    expect(invited.status, invited.text).toBe(201);
    const token = String(invited.json?.["token"]);
    secrets.push(token, String(invited.json?.["tokenPrefix"]));
    const claimed = await carlos.send("POST", "/api/v1/invites/claim", { token });
    expect(claimed.status, claimed.text).toBe(200);
    const carlosMember = await memberOf(casaA, carlos.id);
    expect((await ana.send("PATCH", H(casaA, `/members/${carlosMember}`), { role: "ADMIN" })).status).toBe(200);
    expect((await ana.send("DELETE", H(casaA, `/invites/${String(invited.json?.["id"])}`))).status).toBe(200);
    expect((await ana.send("PUT", H(casaA, "/modules/lists"), { enabled: false })).status).toBe(200);
    expect((await ana.send("PUT", H(casaA, "/modules/lists"), { enabled: true })).status).toBe(200);
    expect((await ana.send("DELETE", H(casaA, `/members/${abuelo}`), { anonymize: true })).status).toBe(200);
    expect((await ana.send("POST", H(casaA, "/status"), { status: "ARCHIVED" })).status).toBe(200);
    expect((await ana.send("POST", H(casaA, "/status"), { status: "ACTIVE" })).status).toBe(200);

    const rows = (await rowsOf(casaA)).slice(before);
    expect(rows.map((row) => row.event)).toEqual([
      "core.household.updated",
      "core.member.joined",
      "core.invite.created",
      "core.member.joined",
      "core.member.roleChanged",
      "core.invite.revoked",
      "core.module.disabled",
      "core.module.enabled",
      "core.member.left",
      "core.household.statusChanged",
      "core.household.statusChanged",
    ]);
    // Quien se une por invitación es su propio actor; lo demás lo hizo Ana.
    expect(rows.map((row) => row.actorMemberId)).toEqual([anaMember, anaMember, anaMember, carlosMember, anaMember, anaMember, anaMember, anaMember, anaMember, anaMember, anaMember]);
    expect(rows[0]?.changes).toEqual({ name: { from: "Casa A", to: "Casa Azul" }, icon: { from: null, to: "🏠" } });

    // La lectura: de lo más reciente a lo más antiguo, con el resumen en el idioma del lector.
    const page = await activity(ana, casaA, "?limit=11");
    expect(page.items.map((entry) => entry.summary)).toEqual([
      "El hogar pasó de archivado a activo",
      "El hogar pasó de activo a archivado",
      "Antiguo miembro fue expulsado del hogar",
      "Se activó el módulo Listas",
      "Se desactivó el módulo Listas",
      "Se revocó una invitación con el rol Miembro",
      "El rol de Carlos pasó de Miembro a Administrador",
      "Carlos se unió al hogar",
      "Se creó una invitación con el rol Miembro",
      "Antiguo miembro se unió al hogar",
      "Se cambiaron los ajustes del hogar",
    ]);
    expect(page.items[0]).toMatchObject({
      event: "core.household.statusChanged",
      module: "core",
      actorKind: "user",
      actor: { memberId: anaMember, displayName: "Ana" },
      ref: { moduleId: "core", entityType: "household", entityId: casaA },
    });
    expect(page.items[7]?.actor).toEqual({ memberId: carlosMember, displayName: "Carlos" });
    expect(page.nextCursor).not.toBeNull();
    // Un miembro anonimizado deja de aparecer con su nombre TAMBIÉN en el historial: no se guardó.
    expect(JSON.stringify(await rowsOf(casaA))).not.toContain("Abuelo");
  });

  it("RF-NUC-110 (escrituras que no cambian nada o fallan): repetir una revocación, dejar un módulo como estaba o una escritura rechazada no registran nada", async () => {
    const invited = await ana.send("POST", H(casaA, "/invites"), { expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    secrets.push(String(invited.json?.["token"]), String(invited.json?.["tokenPrefix"]));
    const inviteId = String(invited.json?.["id"]);
    const before = (await rowsOf(casaA)).length;
    expect((await ana.send("DELETE", H(casaA, `/invites/${inviteId}`))).status).toBe(200);
    expect((await ana.send("DELETE", H(casaA, `/invites/${inviteId}`))).status).toBe(200);
    expect((await ana.send("PUT", H(casaA, "/modules/lists"), { enabled: true })).status).toBe(200);
    expect((await ana.send("PATCH", H(casaA), { name: "Casa Azul" })).status).toBe(200);
    // La única propietaria no puede degradarse (409 `LAST_OWNER`): la transacción se deshace entera.
    const demoted = await ana.send("PATCH", H(casaA, `/members/${anaMember}`), { role: "MEMBER" });
    expect(demoted.status).toBe(409);
    expect((await ana.send("POST", H(casaA, "/status"), { status: "ACTIVE" })).status).toBe(409);
    expect((await eventsOf(casaA)).slice(before)).toEqual(["core.invite.revoked"]);
  });

  it("RF-NUC-110: ni las entradas guardadas ni la respuesta de la API llevan tokens, contraseñas, correos ni cookies", async () => {
    const stored = JSON.stringify([...(await rowsOf(casaA)), ...(await rowsOf(casaB)), ...(await rowsOf(personalA))]);
    const served = (await ana.get(H(casaA, "/activity?limit=100"))).text;
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThan(5);
      expect(stored).not.toContain(secret);
      expect(served).not.toContain(secret);
    }
    for (const text of [stored, served]) {
      expect(text).not.toContain("@fogarr.test");
      expect(text).not.toMatch(/tokenHash|tokenPrefix|password/i);
    }
    // Las entregas pendientes son solo las de los suscriptores (Listas y los
    // módulos con responsables consumen `core.member.left`, RF-LIS-15 CA5 y RF-MAN-31, y Gastos
    // el cambio de estado y quién entra y sale, RF-GAS-42 y RF-GAS-19 CA5) y tampoco llevan secretos.
    const outbox = await integrationDb().selectFrom("core_event_outbox").selectAll().execute();
    expect(new Set(outbox.map((row) => `${row.event}:${row.consumer}`))).toEqual(new Set(outbox.length > 0 ? ["core.household.statusChanged:expenses", "core.member.joined:expenses", "core.member.left:expenses", "core.member.left:lists", "core.member.left:maintenance", "core.member.left:pets", "core.member.left:vehicles"] : []));
    for (const secret of secrets) expect(JSON.stringify(outbox)).not.toContain(secret);
    expect(JSON.stringify(outbox)).not.toContain("@fogarr.test");
  });

  it("RNF-NUC-01 (actividad): la actividad de un hogar ajeno responde 404, idéntico al de un hogar inexistente, y un cursor ajeno no enseña nada", async () => {
    const foreign = await berta.get(H(casaA, "/activity"));
    const missing = await berta.get(H(createId(), "/activity"));
    expect(foreign.status).toBe(404);
    expect(foreign.text).toBe(missing.text);
    expect((await call("GET", H(casaA, "/activity"))).status).toBe(401);

    const mine = await activity(berta, casaB);
    expect(mine.items.map((entry) => entry.event)).toEqual(["lists.list.created", "core.household.created"]);
    const theirs = await activity(ana, casaA, "?limit=1");
    // El cursor de Casa A no es una fila de Casa B: la página sale vacía, no con datos de A.
    const crossed = await activity(berta, casaB, `?cursor=${String(theirs.nextCursor)}`);
    expect(crossed.items).toEqual([]);
    // Los filtros por entidad o miembro de otro hogar tampoco encuentran nada.
    expect((await activity(berta, casaB, `?member=${anaMember}`)).items).toEqual([]);
    expect((await activity(berta, casaB, `?refModule=core&refType=household&refId=${casaA}`)).items).toEqual([]);
  });

  it("RF-NUC-110: la actividad no se puede crear, modificar ni borrar por la API: solo existe la lectura", async () => {
    expect(Object.keys(contract.core.activity)).toEqual(["list"]);
    const before = JSON.stringify(await rowsOf(casaA));
    const first = (await rowsOf(casaA))[0]?.id ?? "";
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const url of [H(casaA, "/activity"), H(casaA, `/activity/${first}`)]) {
        const reply = await ana.send(method, url, { summaryKey: "otra", event: "core.household.created" });
        expect([404, 405], `${method} ${url}`).toContain(reply.status);
      }
    }
    expect(JSON.stringify(await rowsOf(casaA))).toBe(before);
  });

  it("RF-NUC-110 (lectura): pagina por cursor sin repetir ni saltarse entradas y filtra por módulo, miembro y entidad", async () => {
    const total = (await rowsOf(casaA)).length;
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: Entry[]; nextCursor: string | null } = await activity(ana, casaA, `?limit=4${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...page.items.map((entry) => entry.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(total);
    expect(new Set(seen).size).toBe(total);
    expect(seen).toEqual((await rowsOf(casaA)).map((row) => row.id).reverse());

    const carlosMember = await memberOf(casaA, carlos.id);
    expect((await activity(ana, casaA, `?member=${carlosMember}`)).items.map((entry) => entry.event)).toEqual(["core.member.joined"]);
    expect((await activity(ana, casaA, `?refModule=core&refType=member&refId=${carlosMember}`)).items.map((entry) => entry.event)).toEqual([
      "core.member.roleChanged",
      "core.member.joined",
    ]);
    // La única de Listas: la lista «Compra» con la que nació el hogar (RF-LIS-06).
    expect((await activity(ana, casaA, "?module=lists")).items.map((entry) => entry.event)).toEqual(["lists.list.created"]);
    expect((await activity(ana, casaA, "?module=core&limit=100")).items).toHaveLength(total - 1);
    expect((await ana.get(H(casaA, "/activity?module=inventado"))).status).toBe(400);
  });

  it("RF-NUC-58 (actividad), RF-NUC-36 (actividad): la actividad de un módulo desactivado se sigue viendo; la de un módulo sin acceso (`NONE`) no se enseña a ese miembro", async () => {
    const carlosMember = await memberOf(casaA, carlos.id);
    // Una entrada de «Listas» con una clave de resumen que no tiene texto.
    const entryId = createId();
    const list = await integrationDb().selectFrom("lists_list").select("id").where("householdId", "=", casaA).executeTakeFirstOrThrow();
    await integrationDb()
      .insertInto("core_activity")
      .values({ id: entryId, householdId: casaA, actorMemberId: anaMember, actorKind: "user", event: "lists.list.created", refModule: "lists", refType: "list", refId: list.id, summaryKey: "lists.activity.list.inventado" })
      .execute();
    expect((await ana.send("PUT", H(casaA, "/modules/lists"), { enabled: false })).status).toBe(200);
    const visible = await activity(ana, casaA, "?module=lists");
    expect(visible.items.map((entry) => entry.id)).toContain(entryId);
    // Sin texto para ese evento, el resumen no es la clave cruda.
    expect(visible.items.find((entry) => entry.id === entryId)?.summary).toBe("Actividad registrada");

    await integrationDb().insertInto("core_member_module_access").values({ householdId: casaA, memberId: carlosMember, moduleId: "lists", access: "NONE" }).execute();
    expect((await activity(carlos, casaA, "?limit=100")).items.some((entry) => entry.id === entryId)).toBe(false);
    expect((await activity(ana, casaA, "?limit=100")).items.some((entry) => entry.id === entryId)).toBe(true);
  });
});
