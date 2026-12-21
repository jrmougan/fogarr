import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CalendarListOutput } from "@fogarr/core/contract";
import { CALENDAR_MAX_PROVIDER_ITEMS, type ModuleAccess } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn, zonedInstant } from "@fogarr/core/lib/dates";
import { calendarConfig, configureCalendar } from "@/core/calendar";
import { loadEnv } from "@/core/config";
import { loadHouseholdContext } from "@/core/households";
import { defineRegistry, type CalendarItem } from "@/core/kernel";
import { upsert } from "@/core/reminders";
import { fakeCalendarCalls, resetFakeCalendar, setFakeCalendarBehavior, setFakeCalendarItems, withFakeCalendarProviders } from "@/core/testing/calendar";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { registry as installed } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Agenda del hogar de extremo a extremo contra PostgreSQL REAL (RF-NUC-100 a RF-NUC-104 y la
// herramienta MCP `core_list_calendar`, RF-NUC-145): el arranque de verdad con proveedores de
// agenda FALSOS en Vehículos y Mascotas (`@/core/testing/calendar`), porque ningún módulo aporta
// todavía elementos. Recordatorios manuales por la API y de módulo por el puerto. Fechas
// relativas a hoy en Madrid: el servicio usa la hora real.

const ORIGIN = "https://fogarr.test";
const TIMEOUT_MS = 300;

const today = () => todayIn("Europe/Madrid", new Date());
const inDays = (days: number) => addToPlainDate(today(), { days });

describe.skipIf(!integrationDatabaseAvailable())("agenda del hogar (PostgreSQL)", () => {
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-calendar-"));
  const mcp = createMcpHarness(() => app);
  const registry = defineRegistry(withFakeCalendarProviders(installed.manifests, ["vehicles", "pets"]));

  beforeAll(async () => {
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: process.env["DATABASE_URL"],
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_PUSH: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
      }),
    );
    app = createApp(deps);
    configureCalendar({ ...calendarConfig(), providerTimeoutMs: TIMEOUT_MS });
  });
  beforeEach(() => resetFakeCalendar());
  afterAll(async () => {
    await deps?.jobs.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ Ayudas

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;
  async function request(key: string, method: string, url: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
    const headers: Record<string, string> = { authorization: `Bearer ${key}`, origin: ORIGIN };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await app.request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  }
  async function calendar(person: McpPerson, query: Record<string, string>, householdId = person.householdId): Promise<CalendarListOutput> {
    const reply = await request(person.key, "GET", H(householdId, `/calendar?${new URLSearchParams(query)}`));
    expect(reply.status, JSON.stringify(reply.json)).toBe(200);
    return reply.json as unknown as CalendarListOutput;
  }
  const ids = (output: CalendarListOutput) => output.items.map((item) => item.id);
  const month = () => ({ from: today(), to: inDays(30) });

  /** Un hogar con Vehículos y Mascotas activos (y Listas, sin proveedor). */
  const home = () => mcp.household({ modules: ["vehicles", "pets", "lists"] });

  async function manual(person: McpPerson, body: Record<string, unknown>): Promise<string> {
    const reply = await request(person.key, "POST", H(person.householdId, "/reminders"), body);
    expect(reply.status, JSON.stringify(reply.json)).toBe(201);
    return String(reply.json["id"]);
  }
  /** Un recordatorio de Vehículos por el puerto, como lo creará el módulo. */
  async function vehicleReminder(person: McpPerson, dueDate: string): Promise<string> {
    const { ctx } = await loadHouseholdContext({ kind: "user", userId: person.userId, deviceId: null }, person.householdId, { descriptors: registry.descriptors, disabledModules: [], now: new Date() });
    const record = await upsert(ctx, { ref: { moduleId: "vehicles", entityType: "vehicle", entityId: "coche" }, kind: "vehicles.itv", dedupeKey: "vehicles.itv:coche", titleKey: "vehicles.module.name", dueDate });
    return record.id;
  }
  const item = (overrides: Partial<CalendarItem> & { id: string }): CalendarItem =>
    ({ date: inDays(2), ref: { moduleId: "vehicles", entityType: "vehicle", entityId: "coche" }, kind: "vehicles.insurance", title: "Seguro del coche", ...overrides }) as CalendarItem;
  const setAccess = (person: McpPerson, moduleId: string, access: ModuleAccess) =>
    integrationDb().insertInto("core_member_module_access").values({ householdId: person.householdId, memberId: person.memberId, moduleId, access }).execute();

  // ------------------------------------------------------------------ API

  it("RF-NUC-100: fusiona recordatorios (de día completo, con hora y de un módulo) con los elementos de los módulos, ordenados por día, día completo antes que hora, hora y título", async () => {
    const ana = await home();
    const plants = await manual(ana, { title: "Regar las plantas", dueDate: inDays(2) });
    const dueAt = zonedInstant(inDays(2), "18:30", "Europe/Madrid");
    const call = await manual(ana, { title: "Llamar al fontanero", dueAt: dueAt.toISOString() });
    const itv = await vehicleReminder(ana, inDays(1));
    const morning = zonedInstant(inDays(2), "09:00", "Europe/Madrid");
    setFakeCalendarItems("vehicles", ana.householdId, [
      item({ id: "vehicles:vehicle:coche:insurance" }),
      item({ id: "vehicles:vehicle:coche:wash", title: "Lavado", startsAt: morning.toISOString(), endsAt: new Date(morning.getTime() + 3_600_000).toISOString(), memberIds: [ana.memberId], icon: "Droplets" }),
    ]);
    setFakeCalendarItems("pets", ana.householdId, [
      { id: "pets:pet:luna:vet", date: inDays(3), ref: { moduleId: "pets", entityType: "pet", entityId: "luna" }, kind: "pets.vet", titleKey: "pets.module.name" },
    ]);

    const output = await calendar(ana, month());
    expect(output.errors).toEqual([]);
    expect(output.truncated).toBe(false);
    expect(ids(output)).toEqual([
      `core:reminder:${itv}`,
      `core:reminder:${plants}`,
      "vehicles:vehicle:coche:insurance",
      "vehicles:vehicle:coche:wash",
      `core:reminder:${call}`,
      "pets:pet:luna:vet",
    ]);
    const [first, second, third, fourth, fifth, sixth] = output.items;
    expect(first).toMatchObject({ source: "reminder", moduleId: "vehicles", kind: "vehicles.itv", title: "Vehículos", date: inDays(1), allDay: true, startsAt: null, path: `/h/${ana.householdId}/vehicles/coche`, overdue: false, amount: null });
    expect(first?.reminder).toMatchObject({ id: itv, dueDate: inDays(1), status: "PENDING" });
    expect(second).toMatchObject({ moduleId: "core", kind: "core.manual", title: "Regar las plantas", allDay: true, memberIds: [], ref: null, path: `/h/${ana.householdId}/reminders/${plants}` });
    expect(third).toMatchObject({ source: "module", moduleId: "vehicles", kind: "vehicles.insurance", allDay: true, icon: null, reminder: null, path: `/h/${ana.householdId}/vehicles/coche` });
    expect(fourth).toMatchObject({ title: "Lavado", allDay: false, startsAt: morning.toISOString(), endsAt: new Date(morning.getTime() + 3_600_000).toISOString(), memberIds: [ana.memberId], icon: "Droplets" });
    expect(fifth).toMatchObject({ title: "Llamar al fontanero", allDay: false, startsAt: dueAt.toISOString(), date: inDays(2) });
    expect(sixth).toMatchObject({ title: "Mascotas", moduleId: "pets", date: inDays(3) });
    // El proveedor recibe el rango tal cual, en nombre de quien mira.
    expect(fakeCalendarCalls("vehicles")).toEqual([{ householdId: ana.householdId, memberId: ana.memberId, range: month() }]);
  });

  it("RF-NUC-100 (sin duplicados, entrada no fiable): un id repetido sale una vez (el primero) y lo mal formado se descarta sin error", async () => {
    const ana = await home();
    setFakeCalendarItems("vehicles", ana.householdId, [
      item({ id: "vehicles:a", title: "El primero" }),
      item({ id: "vehicles:a", title: "El repetido" }),
      item({ id: "pets:b" }),
      item({ id: "vehicles:c", ref: { moduleId: "pets", entityType: "pet", entityId: "luna" } }),
      item({ id: "vehicles:d", kind: "pets.vet" }),
      item({ id: "vehicles:e", date: inDays(31) }),
      item({ id: "vehicles:f", date: "2027-02-30" }),
      item({ id: "vehicles:g", startsAt: "pronto" }),
      { ...item({ id: "vehicles:h" }), titleKey: "vehicles.module.name" } as CalendarItem,
    ]);
    const output = await calendar(ana, month());
    expect(output.items.map((entry) => [entry.id, entry.title])).toEqual([["vehicles:a", "El primero"]]);
    expect(output.errors).toEqual([]);
  });

  it("RF-NUC-100 (aislamiento): la agenda de un hogar ajeno es 404 y su proveedor no se llama", async () => {
    const ana = await home();
    const other = await home();
    const reply = await request(other.key, "GET", H(ana.householdId, `/calendar?${new URLSearchParams(month())}`));
    expect(reply.status).toBe(404);
    expect(fakeCalendarCalls("vehicles")).toEqual([]);
  });

  it("RF-NUC-100 (módulos accesibles), RF-NUC-36: un LIMITED sin acceso a Vehículos no ve sus elementos ni sus recordatorios y su proveedor no se llama; un módulo desactivado no se consulta", async () => {
    const ana = await home();
    const eva = await mcp.join(ana.householdId, "LIMITED", "Eva");
    await setAccess(eva, "vehicles", "NONE");
    await vehicleReminder(ana, inDays(1));
    setFakeCalendarItems("vehicles", ana.householdId, [item({ id: "vehicles:a" })]);
    setFakeCalendarItems("pets", ana.householdId, [item({ id: "pets:b", ref: { moduleId: "pets", entityType: "pet", entityId: "luna" }, kind: "pets.vet" })]);

    expect(ids(await calendar(eva, month()))).toEqual(["pets:b"]);
    expect(fakeCalendarCalls("vehicles")).toEqual([]);
    expect(fakeCalendarCalls("pets").map((call) => call.memberId)).toEqual([eva.memberId]);
    expect((await calendar(ana, month())).items.map((entry) => entry.moduleId)).toEqual(["vehicles", "pets", "vehicles"]);

    await mcp.setModule(ana.householdId, "pets", false);
    expect((await calendar(ana, month())).items.map((entry) => entry.moduleId)).toEqual(["vehicles", "vehicles"]);
    expect(fakeCalendarCalls("pets")).toHaveLength(2);
    expect(fakeCalendarCalls("vehicles")).toHaveLength(2);
  });

  it(`RF-NUC-104: un proveedor que tarda más del plazo se corta (TIMEOUT, con su señal abortada) y el resto llega a tiempo; uno roto es FAILED`, async () => {
    const ana = await home();
    await manual(ana, { title: "Regar", dueDate: inDays(1) });
    setFakeCalendarItems("pets", ana.householdId, [item({ id: "pets:b", ref: { moduleId: "pets", entityType: "pet", entityId: "luna" }, kind: "pets.vet" })]);
    setFakeCalendarItems("vehicles", ana.householdId, [item({ id: "vehicles:a" })]);
    setFakeCalendarBehavior("vehicles", { mode: "slow", ms: 10_000 });
    const startedAt = performance.now();
    const slow = await calendar(ana, month());
    expect(performance.now() - startedAt).toBeLessThan(TIMEOUT_MS + 1_500);
    expect(slow.errors).toEqual([{ moduleId: "vehicles", code: "TIMEOUT" }]);
    expect(slow.items.map((entry) => entry.moduleId)).toEqual(["core", "pets"]);

    setFakeCalendarBehavior("vehicles", { mode: "throw" });
    const broken = await calendar(ana, month());
    expect(broken.errors).toEqual([{ moduleId: "vehicles", code: "FAILED" }]);
    expect(broken.items.map((entry) => entry.moduleId)).toEqual(["core", "pets"]);
  });

  it("RF-NUC-100 (rango): más de 366 días o `to` antes de `from`, 422 en `to`; 366 justos valen", async () => {
    const ana = await home();
    for (const query of [
      { from: today(), to: inDays(366) },
      { from: today(), to: inDays(-1) },
    ]) {
      const reply = await request(ana.key, "GET", H(ana.householdId, `/calendar?${new URLSearchParams(query)}`));
      expect(reply.status, JSON.stringify(query)).toBe(422);
      expect(reply.json).toMatchObject({ code: "VALIDATION_ERROR", data: { field: "to" } });
    }
    expect((await calendar(ana, { from: today(), to: inDays(365) })).items).toEqual([]);
  });

  it("RF-NUC-85 (agenda): con includeOverdue salen además los pendientes vencidos antes de from, marcados; sin él, no; los hechos nunca", async () => {
    const ana = await home();
    const late = await manual(ana, { title: "Pagar la comunidad", dueDate: inDays(-3) });
    const done = await manual(ana, { title: "Ya hecho", dueDate: inDays(-2) });
    expect((await request(ana.key, "POST", H(ana.householdId, `/reminders/${done}/complete`), {})).status).toBe(200);
    const soon = await manual(ana, { title: "Regar", dueDate: inDays(1) });

    expect(ids(await calendar(ana, month()))).toEqual([`core:reminder:${soon}`]);
    const withOverdue = await calendar(ana, { ...month(), includeOverdue: "true" });
    expect(ids(withOverdue)).toEqual([`core:reminder:${late}`, `core:reminder:${soon}`]);
    expect(withOverdue.items[0]).toMatchObject({ overdue: true, date: inDays(-3) });
    expect(withOverdue.items[1]).toMatchObject({ overdue: false });
    // Un pasado sin vencidos de antes: el que vence dentro del rango sale, también vencido.
    expect(ids(await calendar(ana, { from: inDays(-5), to: inDays(-1) }))).toEqual([`core:reminder:${late}`]);
    // Desde un día futuro, los pendientes entre hoy y `from` no están vencidos: no salen.
    expect(ids(await calendar(ana, { from: inDays(5), to: inDays(10), includeOverdue: "true" }))).toEqual([`core:reminder:${late}`]);
  });

  it("RF-NUC-102: filtro por fuente (`core`, módulos) y «solo lo mío» (solo lo asignado a mí)", async () => {
    const ana = await home();
    const luis = await mcp.join(ana.householdId, "MEMBER", "Luis");
    const mine = await manual(ana, { title: "Mío", dueDate: inDays(1), assigneeMemberIds: [ana.memberId] });
    const his = await manual(ana, { title: "De Luis", dueDate: inDays(1), assigneeMemberIds: [luis.memberId] });
    const everyone = await manual(ana, { title: "De todos", dueDate: inDays(1) });
    const itv = await vehicleReminder(ana, inDays(2));
    setFakeCalendarItems("vehicles", ana.householdId, [item({ id: "vehicles:a", memberIds: [luis.memberId] })]);
    setFakeCalendarItems("pets", ana.householdId, [item({ id: "pets:b", ref: { moduleId: "pets", entityType: "pet", entityId: "luna" }, kind: "pets.vet" })]);

    expect(ids(await calendar(ana, { ...month(), member: ana.memberId }))).toEqual([`core:reminder:${mine}`]);
    // Sin el filtro, lo de todos sí sale (aquí, por fuente).
    expect(ids(await calendar(ana, { ...month(), modules: "core" }))).toEqual([`core:reminder:${his}`, `core:reminder:${everyone}`, `core:reminder:${mine}`]);
    expect(fakeCalendarCalls("vehicles")).toHaveLength(1);
    expect(fakeCalendarCalls("pets")).toHaveLength(1);
    // Los recordatorios de un módulo son de su módulo; el proveedor que no se pide no se llama.
    expect(ids(await calendar(ana, { ...month(), modules: "vehicles" }))).toEqual(["vehicles:a", `core:reminder:${itv}`]);
    expect(fakeCalendarCalls("pets")).toHaveLength(1);
  });

  it("RF-NUC-169 (d, k) y RF-NUC-168 (agenda): sin lo que no sale en el calendario ni las tomas sin confirmar; uno por turnos es uno más, con el asignado de su turno", async () => {
    const ana = await home();
    const luis = await mcp.join(ana.householdId, "MEMBER", "Luis");
    const shown = await manual(ana, { title: "Sale", dueDate: inDays(1) });
    await manual(ana, { title: "No sale", dueDate: inDays(1), showInCalendar: false });
    const turn = await manual(ana, { title: "Basura", dueDate: inDays(2), recurrence: { unit: "WEEK", every: 1, anchor: "DUE" }, rotation: { mode: "OCCURRENCE", memberIds: [luis.memberId, ana.memberId] } });
    // Una toma de un módulo (`CONFIRM`) que ya ha quedado sin confirmar.
    const { ctx } = await loadHouseholdContext({ kind: "user", userId: ana.userId, deviceId: null }, ana.householdId, { descriptors: registry.descriptors, disabledModules: [], now: new Date() });
    const dueAt = new Date(`${inDays(1)}T09:00:00Z`);
    const toma = await upsert(ctx, { ref: { moduleId: "vehicles", entityType: "vehicle", entityId: "coche" }, kind: "vehicles.toma", dedupeKey: "vehicles.toma:coche", titleKey: "vehicles.module.name", dueAt, missedPolicy: "CONFIRM", overdueNotifyMinutes: 60 } as Parameters<typeof upsert>[1]);
    await integrationDb().updateTable("core_reminder").set({ status: "UNCONFIRMED" }).where("id", "=", toma.id).execute();

    const all = await calendar(ana, { ...month(), includeOverdue: "true" });
    expect(ids(all)).toEqual([`core:reminder:${shown}`, `core:reminder:${turn}`]);
    const turnEntry = all.items[1];
    expect(turnEntry?.memberIds).toEqual([luis.memberId]);
    expect(turnEntry?.reminder?.rotation).toMatchObject({ mode: "OCCURRENCE", memberIds: [luis.memberId, ana.memberId] });
    // «Solo lo mío»: el turno es de Luis, no de Ana; lo de todos tampoco sale.
    expect(ids(await calendar(ana, { ...month(), member: ana.memberId }))).toEqual([]);
    expect(ids(await calendar(luis, { ...month(), member: luis.memberId }))).toEqual([`core:reminder:${turn}`]);
  });

  it("RF-NUC-86 (agenda): con el hogar archivado la agenda sale vacía y no se pregunta a ningún proveedor", async () => {
    const ana = await home();
    await manual(ana, { title: "Regar", dueDate: inDays(1) });
    setFakeCalendarItems("vehicles", ana.householdId, [item({ id: "vehicles:a" })]);
    await mcp.setStatus(ana.householdId, "ARCHIVED");
    expect(await calendar(ana, { ...month(), includeOverdue: "true" })).toEqual({ items: [], errors: [], truncated: false });
    expect(fakeCalendarCalls("vehicles")).toEqual([]);
  });

  it("RF-NUC-100 (importe y límite por proveedor): el importe llega aparte del título; más de 1000 de un proveedor se cortan con truncated", async () => {
    const ana = await home();
    setFakeCalendarItems("vehicles", ana.householdId, [
      item({ id: "vehicles:a", amount: { cents: 4550, currency: "EUR" } }),
      ...Array.from({ length: CALENDAR_MAX_PROVIDER_ITEMS }, (_, index) => item({ id: `vehicles:n${String(index).padStart(4, "0")}`, title: "Z" })),
    ]);
    const output = await calendar(ana, month());
    expect(output.truncated).toBe(true);
    expect(output.items).toHaveLength(CALENDAR_MAX_PROVIDER_ITEMS);
    expect(output.items[0]).toMatchObject({ id: "vehicles:a", title: "Seguro del coche", amount: { cents: 4550, currency: "EUR" } });
  });

  // ------------------------------------------------------------------ MCP

  describe("core_list_calendar", () => {
    it("RF-NUC-145 (core_list_calendar): por defecto de hoy a 30 días con los vencidos; salida compacta con el importe legible y el reminderId", async () => {
      const ana = await home();
      const late = await manual(ana, { title: "Pagar la comunidad", dueDate: inDays(-3) });
      const soon = await manual(ana, { title: "Regar", dueDate: inDays(1) });
      setFakeCalendarItems("vehicles", ana.householdId, [item({ id: "vehicles:a", amount: { cents: 4550, currency: "EUR" } }), item({ id: "vehicles:far", date: inDays(31) })]);
      const output = await mcp.ok<{ from: string; to: string; items: Array<Record<string, unknown>>; errors: unknown[]; truncated: boolean }>(ana.key, "core_list_calendar", { householdId: ana.householdId });
      expect(output).toMatchObject({ from: today(), to: inDays(30), errors: [], truncated: false });
      expect(output.items).toEqual([
        { id: `core:reminder:${late}`, title: "Pagar la comunidad", date: inDays(-3), allDay: true, startsAt: null, moduleId: "core", kind: "core.manual", path: `/h/${ana.householdId}/reminders/${late}`, overdue: true, reminderId: late },
        { id: `core:reminder:${soon}`, title: "Regar", date: inDays(1), allDay: true, startsAt: null, moduleId: "core", kind: "core.manual", path: `/h/${ana.householdId}/reminders/${soon}`, overdue: false, reminderId: soon },
        expect.objectContaining({ id: "vehicles:a", moduleId: "vehicles", amountCents: 4550, amountFormatted: expect.stringContaining("45,50") }),
      ]);
      expect(fakeCalendarCalls("vehicles").at(-1)?.range).toEqual({ from: today(), to: inDays(30) });
    });

    it("RF-NUC-145 (core_list_calendar): filtros, solo lo mío y el mismo límite de rango que la API", async () => {
      const ana = await home();
      const luis = await mcp.join(ana.householdId, "MEMBER", "Luis");
      await manual(ana, { title: "De Luis", dueDate: inDays(1), assigneeMemberIds: [luis.memberId] });
      const mine = await manual(ana, { title: "Mío", dueDate: inDays(1), assigneeMemberIds: [ana.memberId] });
      setFakeCalendarItems("vehicles", ana.householdId, [item({ id: "vehicles:a" })]);
      const only = await mcp.ok<{ items: Array<{ id: string }> }>(ana.key, "core_list_calendar", { householdId: ana.householdId, modules: ["core"], onlyMine: true, includeOverdue: false });
      expect(only.items.map((entry) => entry.id)).toEqual([`core:reminder:${mine}`]);
      const tooLong = await mcp.callTool(ana.key, "core_list_calendar", { householdId: ana.householdId, from: today(), to: inDays(366) });
      expect(tooLong.code).toBe("VALIDATION_ERROR");
      const other = await home();
      expect((await mcp.callTool(other.key, "core_list_calendar", { householdId: ana.householdId })).code).toBe("NOT_FOUND");
    });

    it("RF-NUC-147: core_list_calendar se ha ejecutado de verdad en este fichero", () => {
      expect(deps.mcpToolNames).toContain("core_list_calendar");
      expect(mcp.succeeded.has("core_list_calendar")).toBe(true);
    });
  });
});
