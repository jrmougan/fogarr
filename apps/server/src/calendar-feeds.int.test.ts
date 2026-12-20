import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn, zonedInstant } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { createCalendarFeed } from "@/core/calendar";
import { loadHouseholdContext } from "@/core/households";
import { defineRegistry, type CalendarItem } from "@/core/kernel";
import { loadEnv } from "@/core/config";
import { upsert } from "@/core/reminders";
import { resetFakeCalendar, setFakeCalendarItems, withFakeCalendarProviders } from "@/core/testing/calendar";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Feeds ICS de la agenda (RF-NUC-105) y su borrado en la baja (RF-NUC-39) contra PostgreSQL
// REAL: el arranque de verdad (`bootstrap` + `createApp`) con el proveedor de agenda DE PRUEBA
// en Vehículos (ningún módulo aporta todavía elementos). La descarga se pide como la pediría
// un calendario del móvil: sin cookie, sin `Origin`, solo con la URL.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const ZONE = "Europe/Madrid";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
}

interface Feed {
  id: string;
  name: string;
  tokenPrefix: string;
  modules: string[] | null;
  onlyMine: boolean;
  includeAmounts: boolean;
  createdAt: string;
  lastAccessedAt: string | null;
}

/** Desdobla las líneas plegadas y devuelve las líneas de contenido. */
const linesOf = (ics: string) => ics.replace(/\r\n /g, "").split("\r\n");
/** Las propiedades de cada VEVENT, por nombre (con parámetros: `DTSTART;VALUE=DATE`). */
function eventsOf(ics: string): Array<Record<string, string>> {
  const events: Array<Record<string, string>> = [];
  let current: Record<string, string> | null = null;
  for (const line of linesOf(ics)) {
    if (line === "BEGIN:VEVENT") current = {};
    else if (line === "END:VEVENT" && current) {
      events.push(current);
      current = null;
    } else if (current) {
      const colon = line.indexOf(":");
      current[line.slice(0, colon)] = line.slice(colon + 1);
    }
  }
  return events;
}
const uidsOf = (ics: string) => eventsOf(ics).map((event) => event["UID"]).sort();

describe.skipIf(!integrationDatabaseAvailable())("feeds ICS de la agenda (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-calendar-feeds-"));

  // El registro real con el proveedor de agenda falso en Vehículos.
  const fakeRegistry = defineRegistry(withFakeCalendarProviders(registry.manifests, ["vehicles"]));

  async function call(method: string, url: string, body?: unknown, options: { cookie?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}`, origin: ORIGIN, ...options.headers };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    const response = await app.request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers };
  }

  /** Lo que hace un calendario del móvil: GET de la URL, sin cookie ni `Origin`. */
  async function download(url: string, ip?: string): Promise<Reply> {
    const target = url.startsWith(ORIGIN) ? url.slice(ORIGIN.length) : url;
    const response = await app.request(target, { headers: { "x-forwarded-for": ip ?? `192.0.2.${(ipCounter += 1) % 250}` } });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers };
  }

  interface User {
    id: string;
    name: string;
    get(url: string, headers?: Record<string, string>): Promise<Reply>;
    send(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<Reply>;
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

  const userOf = (id: string, name: string, cookie: string): User => ({
    id,
    name,
    get: (url, headers = {}) => call("GET", url, undefined, { cookie, headers }),
    send: (method, url, body = {}, headers = {}) => call(method, url, body, { cookie, headers }),
  });

  let passwordHash = "";
  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return userOf(id, name, await openSession(email));
  }

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

  let ana: User;
  let berta: User;
  let carlos: User;

  async function join(householdId: string, user: User, role: MemberRole): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user.id, displayName: user.name, role }).execute();
    return id;
  }
  const memberOf = async (householdId: string, userId: string) =>
    (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", householdId).where("userId", "=", userId).executeTakeFirstOrThrow()).id;

  /** Hogar nuevo de Ana (`HOME`, todos los módulos activos) con Berta y Carlos como `MEMBER`. */
  async function newHome(): Promise<{ id: string; ana: string; berta: string; carlos: string }> {
    const created = await ana.send("POST", "/api/v1/households", { name: `Hogar ${createId()}`, type: "HOME", timezone: ZONE });
    expect(created.status, created.text).toBe(201);
    const id = String(created.json?.["id"]);
    return { id, ana: await memberOf(id, ana.id), berta: await join(id, berta, "MEMBER"), carlos: await join(id, carlos, "MEMBER") };
  }

  async function createFeed(user: User, householdId: string, body: Record<string, unknown> = {}): Promise<{ feed: Feed; url: string }> {
    const reply = await user.send("POST", H(householdId, "/calendar/feeds"), { name: "Móvil", ...body });
    expect(reply.status, reply.text).toBe(201);
    return reply.json as unknown as { feed: Feed; url: string };
  }
  async function feedOk(url: string): Promise<string> {
    const reply = await download(url);
    expect(reply.status, reply.text).toBe(200);
    return reply.text;
  }
  const tokenOf = (url: string) => (/\/calendar\/feed\/(fgc_[A-Za-z0-9_-]{43})\.ics$/.exec(url)?.[1] ?? "") as string;

  /** Día civil a `days` de hoy en Madrid. */
  const inDays = (days: number) => addToPlainDate(todayIn(ZONE, new Date()), { days });

  /** Elementos de Vehículos: uno de día completo con importe y para Berta, otro con hora para Carlos. */
  function vehicleItems(householdId: string, members: { berta: string; carlos: string }): { allDay: CalendarItem; timed: CalendarItem; startsAt: Date } {
    const startsAt = zonedInstant(inDays(5), "10:00", ZONE);
    const allDay: CalendarItem = {
      id: "vehicles:vehicle:coche:itv",
      date: inDays(3),
      ref: { moduleId: "vehicles", entityType: "vehicle", entityId: "coche" },
      kind: "vehicles.itv",
      title: "ITV del coche",
      memberIds: [members.berta],
      amount: { cents: 4550, currency: "EUR" },
    };
    const timed: CalendarItem = {
      id: "vehicles:vehicle:moto:taller",
      date: inDays(5),
      startsAt: startsAt.toISOString(),
      ref: { moduleId: "vehicles", entityType: "vehicle", entityId: "moto" },
      kind: "vehicles.service",
      title: "Taller de la moto",
      memberIds: [members.carlos],
    };
    setFakeCalendarItems("vehicles", householdId, [allDay, timed]);
    return { allDay, timed, startsAt };
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_calfeeds");
    deps = await bootstrap(
      fakeRegistry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_PUSH: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
      }),
    );
    app = createApp(deps);
    const setup = await call("POST", "/api/v1/setup", {
      name: "Ana",
      email: "ana@fogarr.test",
      password: PASSWORD,
      household: { name: "Casa", timezone: ZONE, currency: "EUR", locale: "es" },
    });
    expect(setup.status, setup.text).toBe(201);
    ana = userOf(String(setup.json?.["userId"]), "Ana", await openSession("ana@fogarr.test"));
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    [berta, carlos] = (await Promise.all(["Berta", "Carlos"].map(createUser))) as [User, User];
  });

  beforeEach(async () => {
    resetFakeCalendar();
    // Los límites de peticiones de una prueba no deben afectar a la siguiente.
    await integrationDb().deleteFrom("core_rate_limit").execute();
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ Gestión

  describe("crear, listar y revocar", () => {
    it("RF-NUC-105 (crear): la URL con el token sale una sola vez; en la base de datos solo su sha256 y el prefijo; la lista no lo lleva", async () => {
      const home = await newHome();
      const created = await createFeed(ana, home.id, { name: "  Mi móvil  ", modules: ["vehicles", "core", "vehicles"], includeAmounts: true });
      expect(created.url).toMatch(new RegExp(`^${ORIGIN}/api/v1/calendar/feed/fgc_[A-Za-z0-9_-]{43}\\.ics$`));
      const token = tokenOf(created.url);
      expect(created.feed).toMatchObject({ name: "Mi móvil", tokenPrefix: token.slice(0, 8), modules: ["vehicles", "core"], onlyMine: false, includeAmounts: true, lastAccessedAt: null });

      const row = await integrationDb().selectFrom("core_calendar_feed").selectAll().where("id", "=", created.feed.id).executeTakeFirstOrThrow();
      expect(row).toMatchObject({ householdId: home.id, memberId: home.ana, tokenHash: sha256(token), tokenPrefix: token.slice(0, 8), revokedAt: null });
      expect(row.filters).toEqual({ modules: ["vehicles", "core"], includeAmounts: true });
      expect(JSON.stringify(row)).not.toContain(token);

      const list = await ana.get(H(home.id, "/calendar/feeds"));
      expect(list.status, list.text).toBe(200);
      expect(list.json?.["items"]).toEqual([created.feed]);
      expect(list.text).not.toContain(token);
      // Cada miembro ve solo los suyos.
      expect((await berta.get(H(home.id, "/calendar/feeds"))).json?.["items"]).toEqual([]);
    });

    it("RF-NUC-105 (crear, decisión 2): con una clave de API o una credencial de dispositivo, 403; solo con sesión web", async () => {
      const home = await newHome();
      const key = await ana.send("POST", "/api/v1/me/api-keys", { name: "Agente" });
      expect(key.status, key.text).toBe(201);
      const withKey = await call("POST", H(home.id, "/calendar/feeds"), { name: "Móvil" }, { headers: { authorization: `Bearer ${String(key.json?.["key"])}`} });
      expect(withKey.status, withKey.text).toBe(403);
      // La lista sí se puede ver con la clave (no lleva el token).
      expect((await call("GET", H(home.id, "/calendar/feeds"), undefined, { headers: { authorization: `Bearer ${String(key.json?.["key"])}` } })).status).toBe(200);
      // Credencial de dispositivo: el mismo servicio con el actor de la aplicación.
      const { ctx } = await loadHouseholdContext({ kind: "user", userId: ana.id, deviceId: "dispositivo" }, home.id, { descriptors: registry.descriptors, disabledModules: [] });
      await expect(createCalendarFeed(ctx, { name: "Móvil" })).rejects.toMatchObject({ status: 403 });
      expect(await integrationDb().selectFrom("core_calendar_feed").select("id").where("householdId", "=", home.id).execute()).toEqual([]);
    });

    it("RF-NUC-105 (decisión 3): como mucho 10 feeds vivos por miembro y hogar (409 CALENDAR_FEED_LIMIT); revocar uno deja crear otro", async () => {
      const home = await newHome();
      const feeds = [];
      for (let index = 0; index < 10; index += 1) feeds.push(await createFeed(ana, home.id, { name: `Feed ${index}` }));
      const over = await ana.send("POST", H(home.id, "/calendar/feeds"), { name: "Uno más" });
      expect(over.status, over.text).toBe(409);
      expect(over.json?.["code"]).toBe("CALENDAR_FEED_LIMIT");
      // El tope es por miembro: Berta sí puede.
      await createFeed(berta, home.id);
      expect((await ana.send("DELETE", H(home.id, `/calendar/feeds/${feeds[0]?.feed.id}`))).status).toBe(200);
      await createFeed(ana, home.id, { name: "Ahora sí" });
    });

    it("RF-NUC-105 (revocar): solo el propio; el de otro miembro o de otro hogar, 404; uno ya revocado, 404; revocado, la descarga da 404", async () => {
      const home = await newHome();
      const other = await newHome();
      const created = await createFeed(ana, home.id);
      expect((await berta.send("DELETE", H(home.id, `/calendar/feeds/${created.feed.id}`))).status).toBe(404);
      expect((await ana.send("DELETE", H(other.id, `/calendar/feeds/${created.feed.id}`))).status).toBe(404);
      await feedOk(created.url);

      const revoked = await ana.send("DELETE", H(home.id, `/calendar/feeds/${created.feed.id}`));
      expect(revoked.status, revoked.text).toBe(200);
      expect(revoked.json).toEqual({ id: created.feed.id, revoked: true });
      expect((await ana.send("DELETE", H(home.id, `/calendar/feeds/${created.feed.id}`))).status).toBe(404);
      expect((await ana.get(H(home.id, "/calendar/feeds"))).json?.["items"]).toEqual([]);
      expect((await download(created.url)).status).toBe(404);
    });
  });

  // ------------------------------------------------------------------ Descarga

  describe("descarga", () => {
    it("RF-NUC-105 (descarga): text/calendar sin sesión; UID estable; día completo con VALUE=DATE; hora en UTC; sin importes, notas ni nombres", async () => {
      const home = await newHome();
      const { startsAt } = vehicleItems(home.id, home);
      const { url } = await createFeed(ana, home.id);
      const reply = await download(url);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.headers.get("content-type")).toMatch(/^text\/calendar/);
      expect(reply.headers.get("cache-control")).toBe("private, no-cache");

      const lines = linesOf(reply.text);
      expect(lines[0]).toBe("BEGIN:VCALENDAR");
      expect(lines).toContain(`X-WR-TIMEZONE:${ZONE}`);
      expect(lines.some((line) => line.startsWith("X-WR-CALNAME:Móvil"))).toBe(true);
      const events = eventsOf(reply.text);
      const itv = events.find((event) => event["UID"] === "vehicles:vehicle:coche:itv@fogarr");
      expect(itv).toMatchObject({ SUMMARY: "ITV del coche", "DTSTART;VALUE=DATE": inDays(3).replaceAll("-", ""), "DTEND;VALUE=DATE": inDays(4).replaceAll("-", "") });
      const taller = events.find((event) => event["UID"] === "vehicles:vehicle:moto:taller@fogarr");
      const utc = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
      expect(taller).toMatchObject({ SUMMARY: "Taller de la moto", DTSTART: utc(startsAt), DTEND: utc(new Date(startsAt.getTime() + 30 * 60_000)) });
      // Sin importes, sin notas y sin nombres de miembros.
      expect(reply.text).not.toContain("45,50");
      expect(reply.text).not.toMatch(/Berta|Carlos|DESCRIPTION|ATTENDEE|ORGANIZER/);

      // El mismo UID en la siguiente descarga.
      expect(uidsOf(await feedOk(url))).toEqual(uidsOf(reply.text));
    });

    it("RF-NUC-105 (idioma del hogar, importes): el título de un recordatorio con clave sale en el idioma del hogar; el importe solo con includeAmounts", async () => {
      const home = await newHome();
      vehicleItems(home.id, home);
      await integrationDb().updateTable("core_household").set({ locale: "en" }).where("id", "=", home.id).execute();
      const { ctx } = await loadHouseholdContext({ kind: "user", userId: ana.id, deviceId: null }, home.id, { descriptors: registry.descriptors, disabledModules: [] });
      const reminder = await upsert(ctx, {
        ref: { moduleId: "vehicles", entityType: "vehicle", entityId: "coche" },
        kind: "vehicles.itv",
        dedupeKey: "vehicles.itv:coche",
        titleKey: "vehicles.module.name",
        dueDate: inDays(10),
      } as Parameters<typeof upsert>[1]);

      const plain = await createFeed(ana, home.id, { name: "Sin importes" });
      const withAmounts = await createFeed(ana, home.id, { name: "Con importes", includeAmounts: true });
      const reminderEvent = eventsOf(await feedOk(plain.url)).find((event) => event["UID"]?.includes(reminder.id));
      expect(reminderEvent).toMatchObject({ SUMMARY: "Vehicles", "DTSTART;VALUE=DATE": inDays(10).replaceAll("-", "") });
      // El navegador pide español: da igual, manda el idioma del hogar.
      expect(eventsOf(await feedOk(plain.url)).find((event) => event["UID"] === "vehicles:vehicle:coche:itv@fogarr")?.["SUMMARY"]).toBe("ITV del coche");
      const priced = eventsOf(await feedOk(withAmounts.url)).find((event) => event["UID"] === "vehicles:vehicle:coche:itv@fogarr");
      expect(priced?.["SUMMARY"]).toMatch(/^ITV del coche · €45\.50$/);
    });

    it("RF-NUC-105 (filtros): modules elige las fuentes y onlyMine deja lo del miembro y lo que no es de nadie", async () => {
      const home = await newHome();
      vehicleItems(home.id, home);
      const { ctx } = await loadHouseholdContext({ kind: "user", userId: ana.id, deviceId: null }, home.id, { descriptors: registry.descriptors, disabledModules: [] });
      const manual = await upsert(ctx, {
        ref: { moduleId: "vehicles", entityType: "vehicle", entityId: "furgo" },
        kind: "vehicles.itv",
        dedupeKey: "vehicles.itv:furgo",
        titleKey: "vehicles.module.name",
        dueDate: inDays(8),
      } as Parameters<typeof upsert>[1]);
      const reminderUid = (await feedOk((await createFeed(berta, home.id, { name: "Todo" })).url)).match(/UID:(core:reminder:[^@\r]+@fogarr)/)?.[1];
      expect(reminderUid).toContain(manual.id);

      // Solo los recordatorios del núcleo: ninguno es de una fuente `core` aquí (los de Vehículos cuentan como Vehículos).
      const onlyVehicles = uidsOf(await feedOk((await createFeed(berta, home.id, { name: "Vehículos", modules: ["vehicles"] })).url));
      expect(onlyVehicles).toEqual(expect.arrayContaining(["vehicles:vehicle:coche:itv@fogarr", "vehicles:vehicle:moto:taller@fogarr"]));
      const onlyCore = uidsOf(await feedOk((await createFeed(berta, home.id, { name: "Núcleo", modules: ["core"] })).url));
      expect(onlyCore.filter((uid) => uid?.startsWith("vehicles:"))).toEqual([]);

      // «Solo lo mío» de Berta: su ITV y el recordatorio sin asignar; no el taller de Carlos.
      const mine = uidsOf(await feedOk((await createFeed(berta, home.id, { name: "Lo mío", onlyMine: true })).url));
      expect(mine).toContain("vehicles:vehicle:coche:itv@fogarr");
      expect(mine).toContain(reminderUid);
      expect(mine).not.toContain("vehicles:vehicle:moto:taller@fogarr");
    });

    it("RF-NUC-105 (permisos en cada descarga): si el miembro pierde el acceso a un módulo, sus elementos desaparecen en la siguiente descarga", async () => {
      const home = await newHome();
      vehicleItems(home.id, home);
      const { url } = await createFeed(berta, home.id);
      expect(uidsOf(await feedOk(url))).toContain("vehicles:vehicle:coche:itv@fogarr");
      await integrationDb().insertInto("core_member_module_access").values({ householdId: home.id, memberId: home.berta, moduleId: "vehicles", access: "NONE" }).execute();
      expect(uidsOf(await feedOk(url)).filter((uid) => uid?.startsWith("vehicles:"))).toEqual([]);
      // Y si el módulo se desactiva en el hogar, igual para todos.
      const anaFeed = await createFeed(ana, home.id);
      expect(uidsOf(await feedOk(anaFeed.url))).toContain("vehicles:vehicle:coche:itv@fogarr");
      expect((await ana.send("PUT", H(home.id, "/modules/vehicles"), { enabled: false })).status).toBe(200);
      expect(uidsOf(await feedOk(anaFeed.url)).filter((uid) => uid?.startsWith("vehicles:"))).toEqual([]);
    });

    it("RF-NUC-105 (decisión 5): un hogar archivado sirve un calendario vacío válido, no un 404", async () => {
      const home = await newHome();
      vehicleItems(home.id, home);
      const { url } = await createFeed(ana, home.id);
      expect(eventsOf(await feedOk(url)).length).toBeGreaterThan(0);
      await integrationDb().updateTable("core_household").set({ status: "ARCHIVED" }).where("id", "=", home.id).execute();
      const text = await feedOk(url);
      expect(text).toContain("BEGIN:VCALENDAR");
      expect(text).toContain("END:VCALENDAR");
      expect(eventsOf(text)).toEqual([]);
    });

    it("RF-NUC-105 (cuenta desactivada): el feed de una cuenta desactivada responde 404", async () => {
      const home = await newHome();
      const dani = await createUser(`Dani${createId().slice(0, 6)}`);
      await join(home.id, dani, "MEMBER");
      const { url } = await createFeed(dani, home.id);
      await feedOk(url);
      await integrationDb().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", dani.id).execute();
      expect((await download(url)).status).toBe(404);
    });

    it("RF-NUC-105 (último acceso): `lastAccessedAt` se anota en la primera descarga y no se reescribe dentro de la hora", async () => {
      const home = await newHome();
      const { feed, url } = await createFeed(ana, home.id);
      const accessed = async () => (await integrationDb().selectFrom("core_calendar_feed").select("lastAccessedAt").where("id", "=", feed.id).executeTakeFirstOrThrow()).lastAccessedAt;
      expect(await accessed()).toBeNull();
      await feedOk(url);
      const first = await accessed();
      expect(first).not.toBeNull();
      await feedOk(url);
      expect((await accessed())?.getTime()).toBe(first?.getTime());
      // Hace más de una hora: se vuelve a anotar.
      await integrationDb().updateTable("core_calendar_feed").set({ lastAccessedAt: new Date(Date.now() - 2 * 60 * 60_000) }).where("id", "=", feed.id).execute();
      await feedOk(url);
      expect((await accessed())?.getTime()).toBeGreaterThan(Date.now() - 60_000);
    });

    it("RF-NUC-105 (decisión 7): un token inventado da 404 y, tras 20 fallos de la misma IP en 10 minutos, 429 con Retry-After; otra IP sigue con 404", async () => {
      const ip = "198.18.0.7";
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const reply = await download(`/api/v1/calendar/feed/fgc_${createId().padEnd(43, "x").slice(0, 43)}.ics`, ip);
        expect(reply.status, `intento ${attempt}`).toBe(404);
      }
      const blocked = await download(`/api/v1/calendar/feed/fgc_${"z".repeat(43)}.ics`, ip);
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(blocked.json?.["data"]).toMatchObject({ retryAfterSeconds: expect.any(Number) });
      expect((await download(`/api/v1/calendar/feed/fgc_${"z".repeat(43)}.ics`, "198.18.0.8")).status).toBe(404);
    });

    it("RF-NUC-105 (decisión 7): pasadas 60 descargas en una hora, el feed responde 429", async () => {
      const home = await newHome();
      const { feed, url } = await createFeed(ana, home.id);
      await feedOk(url);
      // Se llena la ventana actual del contador del feed en vez de hacer 60 descargas.
      const windowMs = 60 * 60_000;
      const now = Date.now();
      await integrationDb()
        .updateTable("core_rate_limit")
        .set({ count: 60 })
        .where("key", "=", `calendar-feed:${feed.id}`)
        .where("windowStart", "=", new Date(now - (now % windowMs)))
        .execute();
      const blocked = await download(url);
      expect(blocked.status, blocked.text).toBe(429);
      expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    });
  });

  // ------------------------------------------------------------------ Baja

  describe("baja del miembro", () => {
    it("RF-NUC-39 (feeds): al salir del hogar se borran sus feeds de ese hogar en la misma transacción y la URL da 404; los de otro hogar siguen", async () => {
      const home = await newHome();
      const other = await newHome();
      const here = await createFeed(carlos, home.id);
      const there = await createFeed(carlos, other.id);
      await feedOk(here.url);

      const left = await carlos.send("DELETE", H(home.id, `/members/${home.carlos}`));
      expect(left.status, left.text).toBe(200);
      expect(await integrationDb().selectFrom("core_calendar_feed").select("id").where("householdId", "=", home.id).where("memberId", "=", home.carlos).execute()).toEqual([]);
      expect((await download(here.url)).status).toBe(404);
      await feedOk(there.url);
    });

    it("RF-NUC-39 (feeds): al expulsarlo, igual", async () => {
      const home = await newHome();
      const { url } = await createFeed(berta, home.id);
      const removed = await ana.send("DELETE", H(home.id, `/members/${home.berta}`));
      expect(removed.status, removed.text).toBe(200);
      expect(await integrationDb().selectFrom("core_calendar_feed").select("id").where("memberId", "=", home.berta).execute()).toEqual([]);
      expect((await download(url)).status).toBe(404);
    });
  });
});
