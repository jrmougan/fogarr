import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contract } from "@fogarr/api/contract";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { loadHouseholdContext } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";
import { runCleanup } from "@/core/maintenance";
import { NotificationError, notify, type NotifyInput } from "@/core/notifications";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Notificaciones (canal `IN_APP`) de extremo a extremo contra PostgreSQL REAL: el arranque de
// verdad (`bootstrap` + `createApp`, con Better Auth) sobre una base de datos recién creada.
// Los avisos del núcleo se provocan por la API; `notify()` se llama además directamente, con
// un contexto de hogar real, como lo hará un módulo (hoy ningún módulo avisa).

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const DAY_MS = 24 * 60 * 60_000;

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
}

interface Item {
  id: string;
  type: string;
  module: string;
  title: string;
  body: string;
  path: string | null;
  ref: { moduleId: string; entityType: string; entityId: string } | null;
  readAt: string | null;
  createdAt: string;
}

describe.skipIf(!integrationDatabaseAvailable())("notificaciones dentro de la aplicación (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-notifications-"));

  interface CallOptions {
    cookie?: string;
    bearer?: string;
    language?: string;
    /** La aplicación no es un navegador: no envía `Origin`. */
    noOrigin?: boolean;
  }

  async function call(method: string, url: string, body?: unknown, options: CallOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}` };
    // La web envía `Origin`; la aplicación (Bearer) no es un navegador y no lo envía.
    if (options.bearer !== undefined) headers["authorization"] = `Bearer ${options.bearer}`;
    else if (!options.noOrigin) headers["origin"] = ORIGIN;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    if (options.language) headers["accept-language"] = options.language;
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
    get(url: string, options?: CallOptions): Promise<Reply>;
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
    get: (url, options = {}) => call("GET", url, undefined, { cookie, ...options }),
    send: (method, url, body = {}) => call(method, url, body, { cookie }),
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
    integrationDb().selectFrom("core_notification").selectAll().where("householdId", "=", householdId).orderBy("createdAt").orderBy("id").execute();
  const memberOf = async (householdId: string, userId: string) =>
    (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", householdId).where("userId", "=", userId).executeTakeFirstOrThrow()).id;
  async function inbox(user: User, householdId: string, query = "", options: CallOptions = {}): Promise<{ items: Item[]; nextCursor: string | null }> {
    const reply = await user.get(H(householdId, `/notifications${query}`), options);
    expect(reply.status, reply.text).toBe(200);
    return reply.json as unknown as { items: Item[]; nextCursor: string | null };
  }
  async function unread(user: User, householdId: string): Promise<number> {
    const reply = await user.get(H(householdId, "/notifications/unread-count"));
    expect(reply.status, reply.text).toBe(200);
    return Number(reply.json?.["count"]);
  }
  /** Contexto de hogar de un usuario, como el que recibe un servicio de módulo. */
  async function contextOf(user: User, householdId: string, now = new Date()): Promise<HouseholdContext> {
    return (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [], now })).ctx;
  }
  async function invite(owner: User, householdId: string, body: Record<string, unknown> = {}): Promise<string> {
    const invited = await owner.send("POST", H(householdId, "/invites"), { expiresAt: new Date(Date.now() + DAY_MS).toISOString(), maxUses: 5, ...body });
    expect(invited.status, invited.text).toBe(201);
    const token = String(invited.json?.["token"]);
    secrets.push(token, String(invited.json?.["tokenPrefix"]));
    return token;
  }
  /** Un aviso cualquiera con textos que existen en `es` (los del núcleo). */
  const notice = (input: Partial<NotifyInput> & Pick<NotifyInput, "recipients">): NotifyInput => ({
    type: "core.test.notice",
    titleKey: "core.notifications.memberJoined.title",
    bodyKey: "core.notifications.memberJoined.body",
    ...input,
  });

  let ana: User;
  let berta: User;
  let carlos: User;
  let dora: User;
  let casaA = "";
  let casaB = "";
  let anaMember = "";
  let carlosMember = "";
  let doraMember = "";
  /** Tokens y secretos que han existido durante la prueba: no pueden aparecer en ninguna notificación. */
  const secrets: string[] = [PASSWORD];

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_notifications");
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
        FOGARR_REGISTRATION: "invite",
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
    ana = userOf(String(setup.json?.["userId"]), await openSession("ana@fogarr.test"));
    anaMember = await memberOf(casaA, ana.id);
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    secrets.push(passwordHash, ana.cookie.split("=")[1] ?? "");
    [berta, carlos, dora] = (await Promise.all(["Berta", "Carlos", "Dora"].map(createUser))) as [User, User, User];
    const created = await berta.send("POST", "/api/v1/households", { name: "Casa B", type: "HOME" });
    expect(created.status, created.text).toBe(201);
    casaB = String(created.json?.["id"]);
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("RF-NUC-48 (aviso): al canjear una invitación reciben un aviso los OWNER y ADMIN con cuenta, y nadie más: ni quien se une, ni los miembros corrientes, ni los miembros sin cuenta", async () => {
    // El asistente y crear un hogar no avisan a nadie.
    expect(await rowsOf(casaA)).toEqual([]);
    expect(await rowsOf(casaB)).toEqual([]);
    const managed = await ana.send("POST", H(casaA, "/members"), { displayName: "Abuelo" });
    expect(managed.status, managed.text).toBe(201);
    expect(await rowsOf(casaA)).toEqual([]);

    const token = await invite(ana, casaA);
    expect((await carlos.send("POST", "/api/v1/invites/claim", { token })).status).toBe(200);
    carlosMember = await memberOf(casaA, carlos.id);
    let rows = await rowsOf(casaA);
    expect(rows.map((row) => row.recipientMemberId)).toEqual([anaMember]);
    expect(rows[0]).toMatchObject({
      type: "core.member.joined",
      titleKey: "core.notifications.memberJoined.title",
      bodyKey: "core.notifications.memberJoined.body",
      params: { name: { member: carlosMember } },
      refModule: "core",
      refType: "member",
      refId: carlosMember,
      readAt: null,
      pushStatus: "SKIPPED",
      emailStatus: "SKIPPED",
    });
    // Repetir el canje (`alreadyMember`) no vuelve a avisar.
    expect((await carlos.send("POST", "/api/v1/invites/claim", { token })).json).toMatchObject({ alreadyMember: true });
    expect(await rowsOf(casaA)).toHaveLength(1);

    // Con Carlos de ADMIN, la siguiente unión avisa a los dos; Dora (quien se une) no recibe nada.
    expect((await ana.send("PATCH", H(casaA, `/members/${carlosMember}`), { role: "ADMIN" })).status).toBe(200);
    expect((await dora.send("POST", "/api/v1/invites/claim", { token })).status).toBe(200);
    doraMember = await memberOf(casaA, dora.id);
    rows = (await rowsOf(casaA)).filter((row) => row.refId === doraMember);
    expect(rows.map((row) => row.recipientMemberId).sort()).toEqual([anaMember, carlosMember].sort());
    expect((await inbox(dora, casaA)).items).toEqual([]);
    expect(await unread(dora, casaA)).toBe(0);

    const page = await inbox(ana, casaA);
    expect(page.items.map((item) => [item.title, item.body])).toEqual([
      ["Nuevo miembro", "Dora se ha unido al hogar"],
      ["Nuevo miembro", "Carlos se ha unido al hogar"],
    ]);
    expect(page.items[0]).toMatchObject({
      type: "core.member.joined",
      module: "core",
      path: `/h/${casaA}/settings/members`,
      ref: { moduleId: "core", entityType: "member", entityId: doraMember },
      readAt: null,
    });
    expect(await unread(ana, casaA)).toBe(2);
    expect(await unread(carlos, casaA)).toBe(1);
  });

  it("RF-NUC-48 (aviso), RF-NUC-10 (aviso): registrarse con una invitación avisa igual que canjearla, y entrar como ADMIN no le avisa a uno mismo", async () => {
    const token = await invite(ana, casaA, { role: "ADMIN" });
    const registered = await call("POST", "/api/v1/register", { name: "Eva", email: "eva@fogarr.test", password: PASSWORD, inviteToken: token });
    expect(registered.status, registered.text).toBe(202);
    const eva = await integrationDb().selectFrom("core_user").select("id").where("email", "=", "eva@fogarr.test").executeTakeFirstOrThrow();
    const evaMember = await memberOf(casaA, eva.id);
    const rows = (await rowsOf(casaA)).filter((row) => row.refId === evaMember);
    expect(rows.map((row) => row.recipientMemberId).sort()).toEqual([anaMember, carlosMember].sort());
  });

  it("RF-NUC-90 (texto): el título y el cuerpo se traducen al servir, al idioma de la petición, y el nombre es el ACTUAL del miembro (no se guardó)", async () => {
    const galician = await inbox(ana, casaA, "?limit=1", { language: "gl" });
    expect(galician.items[0]?.title).toBe("Novo membro");
    expect(galician.items[0]?.body).toBe("Eva uniuse ao fogar");
    expect((await carlos.send("PATCH", H(casaA, `/members/${carlosMember}`), { displayName: "Carlitos" })).status).toBe(200);
    const bodies = (await inbox(ana, casaA)).items.map((item) => item.body);
    expect(bodies).toContain("Carlitos se ha unido al hogar");
    expect(JSON.stringify(await rowsOf(casaA))).not.toMatch(/Carlos|Carlitos|Dora|Eva/);
  });

  it("RF-NUC-90 (bandeja): lista de la más reciente a la más antigua, pagina por cursor sin repetir ni saltarse, filtra las no leídas y cuenta", async () => {
    const stored = (await rowsOf(casaA)).filter((row) => row.recipientMemberId === anaMember);
    expect(stored).toHaveLength(3);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: Item[]; nextCursor: string | null } = await inbox(ana, casaA, `?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
    const times = (await inbox(ana, casaA)).items.map((item) => Date.parse(item.createdAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));

    // Una se marca como leída: sale de `?unread=true`, sigue en la lista y baja el contador.
    const first = seen[0] as string;
    const marked = await ana.send("POST", H(casaA, "/notifications/read"), { ids: [first] });
    expect(marked.status, marked.text).toBe(200);
    expect(marked.json).toEqual({ marked: 1, unreadCount: 2 });
    expect((await inbox(ana, casaA, "?unread=true")).items.map((item) => item.id)).toEqual(seen.slice(1));
    expect((await inbox(ana, casaA, "?unread=false")).items).toHaveLength(3);
    const one = await ana.get(H(casaA, `/notifications/${first}`));
    expect(one.status).toBe(200);
    expect(one.json?.["readAt"]).not.toBeNull();
    // Repetirlo es inocuo y conserva el instante de lectura.
    const again = await ana.send("POST", H(casaA, "/notifications/read"), { ids: [first] });
    expect(again.json).toEqual({ marked: 0, unreadCount: 2 });
    expect((await ana.get(H(casaA, `/notifications/${first}`))).json?.["readAt"]).toBe(one.json?.["readAt"]);
    expect((await ana.get(H(casaA, "/notifications?limit=0"))).status).toBe(400);
  });

  it("RF-NUC-90 (bandeja propia), RNF-NUC-01 (notificaciones): cada usuario solo ve y marca SUS notificaciones; la de otra persona responde 404 idéntico al de una inexistente, y un hogar ajeno, 404 idéntico al de uno inexistente", async () => {
    const anas = (await inbox(ana, casaA)).items.map((item) => item.id);
    const carloses = (await inbox(carlos, casaA)).items.map((item) => item.id);
    expect(carloses.length).toBeGreaterThan(0);
    expect(anas.some((id) => carloses.includes(id))).toBe(false);

    // Carlos, ADMIN del mismo hogar, no puede leer ni marcar una notificación de Ana.
    const target = anas[0] as string;
    const theirs = await carlos.get(H(casaA, `/notifications/${target}`));
    const missing = await carlos.get(H(casaA, `/notifications/${createId()}`));
    expect(theirs.status).toBe(404);
    expect(theirs.text).toBe(missing.text);

    const before = await rowsOf(casaA);
    const markTheirs = await carlos.send("POST", H(casaA, "/notifications/read"), { ids: [target] });
    const markMissing = await carlos.send("POST", H(casaA, "/notifications/read"), { ids: [createId()] });
    expect(markTheirs.status).toBe(404);
    expect(markTheirs.text).toBe(markMissing.text);
    // Mezclar una propia con una ajena no marca NINGUNA.
    const mixed = await carlos.send("POST", H(casaA, "/notifications/read"), { ids: [carloses[0], target] });
    expect(mixed.status).toBe(404);
    expect(await rowsOf(casaA)).toEqual(before);
    // «Marcar todo» de Carlos no toca las de Ana.
    const anaUnread = await unread(ana, casaA);
    const all = await carlos.send("POST", H(casaA, "/notifications/read"), {});
    expect(all.status).toBe(200);
    expect(all.json?.["unreadCount"]).toBe(0);
    expect(await unread(ana, casaA)).toBe(anaUnread);

    // Berta no es miembro de Casa A: todo responde como si el hogar no existiera.
    const ghost = createId();
    for (const [method, rest, body] of [
      ["GET", "/notifications", undefined],
      ["GET", "/notifications/unread-count", undefined],
      ["GET", `/notifications/${target}`, undefined],
      ["POST", "/notifications/read", { ids: [target] }],
      ["POST", "/notifications/read", {}],
    ] as const) {
      const foreign = await call(method, H(casaA, rest), body, { cookie: berta.cookie });
      const nowhere = await call(method, H(ghost, rest), body, { cookie: berta.cookie });
      expect(foreign.status, `${method} ${rest}`).toBe(404);
      expect(foreign.text).toBe(nowhere.text);
      expect((await call(method, H(casaA, rest), body)).status, `${method} ${rest} sin sesión`).toBe(401);
    }
    // Nada de lo anterior ha tocado las notificaciones de Ana.
    expect((await rowsOf(casaA)).filter((row) => row.recipientMemberId === anaMember)).toEqual(before.filter((row) => row.recipientMemberId === anaMember));
    // El cursor de una notificación de Casa A no enseña nada en Casa B.
    expect((await inbox(berta, casaB, `?cursor=${target}`)).items).toEqual([]);
  });

  it("RF-NUC-90 (dispositivo): un dispositivo emparejado lee y marca con su Bearer la bandeja de SU usuario, y solo esa", async () => {
    const pairing = await ana.send("POST", "/api/v1/devices/pairings", {});
    expect(pairing.status, pairing.text).toBe(201);
    const credentials = await call("POST", "/api/v1/devices/token", { grant: "pairing_code", code: pairing.json?.["code"], device: { name: "Móvil de Ana", platform: "ANDROID" } }, { noOrigin: true });
    expect(credentials.status, credentials.text).toBe(200);
    const bearer = String(credentials.json?.["accessToken"]);
    secrets.push(bearer, String(credentials.json?.["refreshToken"]), String(pairing.json?.["code"]));

    const viaDevice = await call("GET", H(casaA, "/notifications"), undefined, { bearer });
    expect(viaDevice.status, viaDevice.text).toBe(200);
    expect(viaDevice.json).toEqual((await ana.get(H(casaA, "/notifications"))).json);
    const count = await call("GET", H(casaA, "/notifications/unread-count"), undefined, { bearer });
    expect(count.json).toEqual({ count: await unread(ana, casaA) });
    const items = (viaDevice.json as unknown as { items: Item[] }).items;
    const pending = items.find((item) => item.readAt === null) as Item;
    const marked = await call("POST", H(casaA, "/notifications/read"), { ids: [pending.id] }, { bearer });
    expect(marked.status, marked.text).toBe(200);
    expect(marked.json?.["marked"]).toBe(1);
    // El dispositivo de Ana no entra en un hogar que no es suyo.
    expect((await call("GET", H(casaB, "/notifications"), undefined, { bearer })).status).toBe(404);
    expect((await call("GET", H(casaA, "/notifications"), undefined, { bearer: "fgd_a_inventado" })).status).toBe(401);
  });

  it("RF-NUC-96: dos llamadas con el mismo `dedupeKey` dejan UNA notificación por destinatario, también si son simultáneas; con `recipients: \"all\"` el autor no recibe la suya", async () => {
    const ctx = await contextOf(ana, casaA);
    const before = (await rowsOf(casaA)).length;
    const active = await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casaA).where("status", "=", "ACTIVE").where("userId", "is not", null).execute();
    const others = active.map((member) => member.id).filter((id) => id !== anaMember);
    expect(others.length).toBeGreaterThanOrEqual(3);

    await Promise.all(Array.from({ length: 8 }, () => notify(ctx, notice({ recipients: "all", dedupeKey: "prueba:simultaneas", params: { name: "x" } }))));
    await notify(ctx, notice({ recipients: "all", dedupeKey: "prueba:simultaneas", params: { name: "x" } }));
    let added = (await rowsOf(casaA)).slice(before);
    // Una por destinatario: todos los miembros activos con cuenta MENOS Ana (la autora) y el miembro sin cuenta.
    expect(added.map((row) => row.recipientMemberId).sort()).toEqual([...others].sort());
    expect(added.every((row) => row.dedupeKey === "prueba:simultaneas")).toBe(true);

    // Otra clave es otra notificación; la misma clave con un destinatario nuevo solo añade la suya.
    await notify(ctx, notice({ recipients: [carlosMember], dedupeKey: "prueba:otra", params: { name: "x" } }));
    await notify(ctx, notice({ recipients: [carlosMember, anaMember], dedupeKey: "prueba:otra", params: { name: "x" } }));
    added = (await rowsOf(casaA)).slice(before).filter((row) => row.dedupeKey === "prueba:otra");
    // Con destinatarios explícitos el autor SÍ puede ser destinatario.
    expect(added.map((row) => row.recipientMemberId).sort()).toEqual([anaMember, carlosMember].sort());
    // Sin `dedupeKey` no se deduplica.
    const count = (await rowsOf(casaA)).length;
    await notify(ctx, notice({ recipients: [carlosMember], params: { name: "x" } }));
    await notify(ctx, notice({ recipients: [carlosMember], params: { name: "x" } }));
    expect((await rowsOf(casaA)).length).toBe(count + 2);
    // La deduplicación es por hogar: la misma clave en otro hogar no choca.
    const ctxB = await contextOf(berta, casaB);
    await notify(ctxB, notice({ recipients: [await memberOf(casaB, berta.id)], dedupeKey: "prueba:simultaneas", params: { name: "x" } }));
    expect(await rowsOf(casaB)).toHaveLength(1);
  });

  it("RF-NUC-90 (destinatarios), RF-NUC-32 (sin avisos): no reciben nada los miembros sin cuenta, los que ya no están activos ni los identificadores de otro hogar", async () => {
    const ctx = await contextOf(ana, casaA);
    const abuelo = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casaA).where("userId", "is", null).executeTakeFirstOrThrow()).id;
    const bertaMember = await memberOf(casaB, berta.id);
    const before = (await rowsOf(casaA)).length;
    const beforeB = (await rowsOf(casaB)).length;
    await notify(ctx, notice({ recipients: [abuelo, bertaMember, "no-existe"], params: { name: "x" } }));
    expect((await rowsOf(casaA)).length).toBe(before);
    expect((await rowsOf(casaB)).length).toBe(beforeB);
  });

  it("RF-NUC-90 (atomicidad): una notificación emitida en una transacción que se deshace no existe", async () => {
    const ctx = await contextOf(ana, casaA);
    const before = await rowsOf(casaA);
    await expect(
      ctx.db.transaction(async (tx) => {
        await notify(ctx, notice({ recipients: "all", dedupeKey: "prueba:deshecha", params: { name: "x" } }), { tx });
        // Dentro de la transacción existe…
        const inside = await tx.selectFrom("core_notification").select("id").where("dedupeKey", "=", "prueba:deshecha").execute();
        expect(inside.length).toBeGreaterThan(0);
        throw new Error("la escritura falla después de avisar");
      }),
    ).rejects.toThrow("la escritura falla");
    // …y fuera, no.
    expect(await rowsOf(casaA)).toEqual(before);

    // Por la API: un canje que se rechaza (hogar lleno) no deja ni miembro ni aviso.
    const full = await bootstrapFullHousehold();
    expect(full.claim.status).toBe(409);
    expect(full.claim.json).toMatchObject({ code: "HOUSEHOLD_FULL" });
    expect(await rowsOf(full.householdId)).toEqual([]);
  });

  /** Un hogar de Berta con el tope de miembros alcanzado, y el intento de Dora de entrar. */
  async function bootstrapFullHousehold(): Promise<{ householdId: string; claim: Reply }> {
    const created = await berta.send("POST", "/api/v1/households", { name: "Casa llena", type: "HOME" });
    const householdId = String(created.json?.["id"]);
    const token = await invite(berta, householdId);
    // Se llena con miembros sin cuenta directamente en la base de datos hasta el tope de la instancia (20).
    const max = 20;
    await integrationDb()
      .insertInto("core_member")
      .values(Array.from({ length: max }, (_, index) => ({ id: createId(), householdId, userId: null, displayName: `Relleno ${index}`, role: "MEMBER" as const })))
      .execute();
    return { householdId, claim: await dora.send("POST", "/api/v1/invites/claim", { token }) };
  }

  it("RF-NUC-36 (notificaciones), RF-NUC-58 (notificaciones): quien no tiene acceso a un módulo ni recibe ni ve sus avisos; un módulo desactivado no avisa y sus avisos dejan de verse", async () => {
    const ctx = await contextOf(ana, casaA);
    const listId = (await integrationDb().selectFrom("lists_list").select("id").where("householdId", "=", casaA).executeTakeFirstOrThrow()).id;
    const lists = (input: Partial<NotifyInput> & Pick<NotifyInput, "recipients">) =>
      notice({ type: "lists.list.shared", ref: { moduleId: "lists", entityType: "list", entityId: listId }, params: { name: "x" }, ...input });
    await integrationDb().insertInto("core_member_module_access").values({ householdId: casaA, memberId: carlosMember, moduleId: "lists", access: "NONE" }).execute();

    // Carlos (sin acceso) no lo recibe; Dora sí, con la ruta de la entidad del módulo.
    await notify(ctx, lists({ recipients: [carlosMember, doraMember], dedupeKey: "listas:1" }));
    const stored = (await rowsOf(casaA)).filter((row) => row.dedupeKey === "listas:1");
    expect(stored.map((row) => row.recipientMemberId)).toEqual([doraMember]);
    const mine = (await inbox(dora, casaA)).items.find((item) => item.type === "lists.list.shared");
    expect(mine).toMatchObject({ module: "lists", path: `/h/${casaA}/lists/${listId}`, ref: { moduleId: "lists", entityType: "list", entityId: listId } });
    const doraUnread = await unread(dora, casaA);
    expect((await dora.get("/api/v1/households")).json?.["items"]).toContainEqual(expect.objectContaining({ id: casaA, hasUnreadNotifications: true }));

    // Dora pierde el acceso: el aviso que ya tenía deja de verse, de contarse y de poder abrirse o marcarse.
    await integrationDb().insertInto("core_member_module_access").values({ householdId: casaA, memberId: doraMember, moduleId: "lists", access: "NONE" }).execute();
    expect((await inbox(dora, casaA)).items.some((item) => item.id === mine?.id)).toBe(false);
    expect(await unread(dora, casaA)).toBe(doraUnread - 1);
    expect((await dora.get(H(casaA, `/notifications/${mine?.id}`))).status).toBe(404);
    expect((await dora.send("POST", H(casaA, "/notifications/read"), { ids: [mine?.id] })).status).toBe(404);
    // Era su único aviso sin leer aparte de los del núcleo: tras leer esos, el selector ya no marca el hogar.
    expect((await dora.send("POST", H(casaA, "/notifications/read"), {})).status).toBe(200);
    expect((await dora.get("/api/v1/households")).json?.["items"]).toContainEqual(expect.objectContaining({ id: casaA, hasUnreadNotifications: false }));
    expect(stored[0] && (await rowsOf(casaA)).find((row) => row.id === stored[0]?.id)?.readAt).toBeNull();
    await integrationDb().deleteFrom("core_member_module_access").where("memberId", "=", doraMember).execute();
    expect((await inbox(dora, casaA)).items.some((item) => item.id === mine?.id)).toBe(true);

    // Módulo desactivado en el hogar: no avisa a nadie y lo que había no se ve hasta reactivarlo.
    expect((await ana.send("PUT", H(casaA, "/modules/lists"), { enabled: false })).status).toBe(200);
    const off = await contextOf(ana, casaA);
    const before = (await rowsOf(casaA)).length;
    await notify(off, lists({ recipients: "all", dedupeKey: "listas:2" }));
    expect((await rowsOf(casaA)).length).toBe(before);
    expect((await inbox(dora, casaA)).items.some((item) => item.id === mine?.id)).toBe(false);
    expect((await ana.send("PUT", H(casaA, "/modules/lists"), { enabled: true })).status).toBe(200);
    expect((await inbox(dora, casaA)).items.some((item) => item.id === mine?.id)).toBe(true);
  });

  it("RF-NUC-90 (selector): `households.list` marca los hogares con notificaciones mías sin leer, y solo esos", async () => {
    const ctx = await contextOf(carlos, casaA);
    expect((await carlos.send("POST", H(casaA, "/notifications/read"), {})).status).toBe(200);
    await notify(ctx, notice({ recipients: [anaMember], params: { name: "x" } }));
    const flags = async (user: User) =>
      Object.fromEntries((((await user.get("/api/v1/households")).json?.["items"] ?? []) as Array<{ id: string; hasUnreadNotifications: boolean }>).map((item) => [item.id, item.hasUnreadNotifications]));
    const anaFlags = await flags(ana);
    expect(anaFlags[casaA]).toBe(true);
    expect(Object.entries(anaFlags).filter(([id]) => id !== casaA).every(([, value]) => value === false)).toBe(true);
    // Las de Ana no encienden el punto de nadie más.
    expect((await flags(carlos))[casaA]).toBe(false);
    const all = await ana.send("POST", H(casaA, "/notifications/read"), {});
    expect(all.json?.["unreadCount"]).toBe(0);
    expect((await flags(ana))[casaA]).toBe(false);
  });

  it("RF-NUC-90 (texto): `notify()` solo admite claves i18n con texto en «es» y parámetros sencillos; lo guardado y lo servido no lleva tokens, contraseñas, correos ni cookies", async () => {
    const ctx = await contextOf(ana, casaA);
    const before = (await rowsOf(casaA)).length;
    // Texto libre en lugar de una clave, una clave que no existe, un tipo sin propietario y un parámetro con forma rara.
    await expect(notify(ctx, notice({ recipients: "all", titleKey: "Hola, tu contraseña es 1234" }))).rejects.toBeInstanceOf(NotificationError);
    await expect(notify(ctx, notice({ recipients: "all", bodyKey: "core.notifications.noExiste" }))).rejects.toBeInstanceOf(NotificationError);
    await expect(notify(ctx, notice({ recipients: "all", type: "inventado.suceso" }))).rejects.toBeInstanceOf(NotificationError);
    await expect(notify(ctx, notice({ recipients: "all", params: { secreto: { token: "abc" } as never } }))).rejects.toBeInstanceOf(NotificationError);
    const rejected = await notify(ctx, notice({ recipients: "all", params: { secreto: { token: "abc" } as never } })).catch((error: Error) => error.message);
    expect(rejected).not.toContain("abc");
    expect((await rowsOf(casaA)).length).toBe(before);

    const stored = JSON.stringify([...(await rowsOf(casaA)), ...(await rowsOf(casaB))]);
    const served = (await ana.get(H(casaA, "/notifications?limit=100"))).text + (await carlos.get(H(casaA, "/notifications?limit=100"))).text;
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThan(5);
      expect(stored).not.toContain(secret);
      expect(served).not.toContain(secret);
    }
    for (const text of [stored, served]) {
      expect(text).not.toContain("@fogarr.test");
      expect(text).not.toMatch(/tokenHash|tokenPrefix|password/i);
    }
    // Lo servido es texto, no claves i18n.
    expect(served).not.toContain("core.notifications.");
    expect(served).not.toMatch(/titleKey|bodyKey|params|dedupeKey|recipientMemberId/);
  });

  it("RF-NUC-90 (solo lectura y marcado): no hay rutas para crear, editar ni borrar notificaciones, y un aviso sin texto no enseña la clave", async () => {
    expect(Object.keys(contract.core.notifications).sort()).toEqual(["get", "list", "markRead", "unreadCount"]);
    const first = (await rowsOf(casaA))[0]?.id ?? "";
    const before = JSON.stringify(await rowsOf(casaA));
    for (const [method, url] of [
      ["POST", H(casaA, "/notifications")],
      ["PUT", H(casaA, `/notifications/${first}`)],
      ["PATCH", H(casaA, `/notifications/${first}`)],
      ["DELETE", H(casaA, `/notifications/${first}`)],
      ["DELETE", H(casaA, "/notifications")],
    ] as const) {
      const reply = await ana.send(method, url, { type: "core.member.joined", recipients: "all" });
      expect([404, 405], `${method} ${url}`).toContain(reply.status);
    }
    expect(JSON.stringify(await rowsOf(casaA))).toBe(before);

    // Una fila con claves que esta versión ya no tiene (una versión anterior las escribió).
    const id = createId();
    await integrationDb()
      .insertInto("core_notification")
      .values({ id, householdId: casaA, recipientMemberId: anaMember, type: "core.antiguo.suceso", titleKey: "core.antiguo.titulo", bodyKey: "core.antiguo.cuerpo" })
      .execute();
    const old = await ana.get(H(casaA, `/notifications/${id}`));
    expect(old.json).toMatchObject({ title: "Aviso nuevo", body: "", path: null, ref: null });
  });

  it("RF-NUC-90 (hogar archivado): con el hogar archivado la bandeja se sigue pudiendo leer y marcar", async () => {
    const created = await berta.send("POST", "/api/v1/households", { name: "Casa vieja", type: "HOME" });
    const householdId = String(created.json?.["id"]);
    const ctx = await contextOf(berta, householdId);
    await notify(ctx, notice({ recipients: [ctx.member.id], params: { name: "x" } }));
    expect((await berta.send("POST", H(householdId, "/status"), { status: "ARCHIVED" })).status).toBe(200);
    expect(await unread(berta, householdId)).toBe(1);
    const marked = await berta.send("POST", H(householdId, "/notifications/read"), {});
    expect(marked.status, marked.text).toBe(200);
    expect(marked.json).toEqual({ marked: 1, unreadCount: 0 });
  });

  it("RF-NUC-90 (retención): la limpieza borra las notificaciones de más de 90 días, leídas o no, y conserva las demás", async () => {
    const now = new Date();
    const at = (days: number) => new Date(now.getTime() - days * DAY_MS);
    const base = { householdId: casaA, recipientMemberId: anaMember, type: "core.test.notice", titleKey: "core.notifications.memberJoined.title", bodyKey: "core.notifications.memberJoined.body" };
    const [oldUnread, oldRead, recent] = [createId(), createId(), createId()];
    await integrationDb()
      .insertInto("core_notification")
      .values([
        { ...base, id: oldUnread, createdAt: at(91) },
        { ...base, id: oldRead, createdAt: at(120), readAt: at(100) },
        { ...base, id: recent, createdAt: at(89) },
      ])
      .execute();
    const total = (await rowsOf(casaA)).length;
    const result = await runCleanup(now);
    expect(result.notifications).toBe(2);
    const left = (await rowsOf(casaA)).map((row) => row.id);
    expect(left).toHaveLength(total - 2);
    expect(left).toContain(recent);
    expect(left).not.toContain(oldUnread);
    expect(left).not.toContain(oldRead);
    expect((await runCleanup(now)).notifications).toBe(0);
  });
});
