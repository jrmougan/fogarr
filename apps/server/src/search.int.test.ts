import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SearchQueryOutput } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { sql } from "kysely";
import { loadEnv } from "@/core/config";
import { defineRegistry, type SearchHit, type SearchProvider, type ServerModuleManifest } from "@/core/kernel";
import { configureSearch, searchConfig } from "@/core/search";
import { integrationDatabaseAvailable, integrationDb } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { registry as installed } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Búsqueda del hogar (RF-NUC-120 a RF-NUC-122) contra PostgreSQL REAL: lo que hace el NÚCLEO con
// lo que le den los proveedores. El de Vehículos es aquí de mentira y a propósito MALO: devuelve
// lo que se le diga, sin filtrar. Los de verdad se prueban en `search-modules.int.test.ts`.

const ORIGIN = "https://fogarr.test";
const TIMEOUT_MS = 400;

type Behavior = { hits: SearchHit[] } | { slowMs: number } | { slowQueries: number } | { fail: true };
let behavior: Behavior = { hits: [] };
/** Consultas de 0,3 s que la fuente lenta ha llegado a terminar. */
let finishedQueries = 0;
const fake: SearchProvider = {
  entities: {},
  async search(ctx, _query, limit) {
    if ("slowQueries" in behavior) {
      for (let index = 0; index < behavior.slowQueries; index += 1) {
        await ctx.db.selectFrom("core_household").select(sql`pg_sleep(0.3)`.as("nap")).execute();
        finishedQueries += 1;
      }
    }
    if ("fail" in behavior) throw new Error("proveedor de prueba roto");
    if ("slowMs" in behavior) await new Promise((resolve) => setTimeout(resolve, (behavior as { slowMs: number }).slowMs));
    return "hits" in behavior ? behavior.hits.slice(0, limit) : [];
  },
  moreHref: (text) => `/vehicles?q=${encodeURIComponent(text)}`,
};
const withFake = (manifests: readonly ServerModuleManifest[]) =>
  manifests.map((manifest) => (manifest.descriptor.id === "vehicles" ? { ...manifest, providers: { ...manifest.providers, search: async () => fake } } : manifest));

describe.skipIf(!integrationDatabaseAvailable())("búsqueda del hogar: el núcleo (PostgreSQL)", () => {
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-search-"));
  const mcp = createMcpHarness(() => app);

  beforeAll(async () => {
    deps = await bootstrap(
      defineRegistry(withFake(installed.manifests)),
      loadEnv({ DATABASE_URL: process.env["DATABASE_URL"], FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_PUSH: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    configureSearch({ ...searchConfig(), providerTimeoutMs: TIMEOUT_MS });
  });
  beforeEach(() => {
    behavior = { hits: [] };
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function get(person: McpPerson, url: string): Promise<{ status: number; body: string }> {
    const response = await app.request(url, { headers: { authorization: `Bearer ${person.key}`, origin: ORIGIN } });
    return { status: response.status, body: await response.text() };
  }
  const urlOf = (householdId: string, q: string) => `/api/v1/households/${householdId}/search?${new URLSearchParams({ q })}`;
  async function search(person: McpPerson, q: string): Promise<SearchQueryOutput> {
    const reply = await get(person, urlOf(person.householdId, q));
    expect(reply.status, reply.body).toBe(200);
    return JSON.parse(reply.body) as SearchQueryOutput;
  }
  const titles = (output: SearchQueryOutput, id: string) => output.groups.find((group) => group.id === id)?.items.map((item) => item.title) ?? [];

  async function vehicle(person: McpPerson, name: string): Promise<SearchHit> {
    const id = createId();
    await integrationDb().insertInto("vehicles_vehicle").values({ id, householdId: person.householdId, name, type: "CAR", updatedAt: new Date() } as never).execute();
    return { ref: { moduleId: "vehicles", entityType: "vehicle", entityId: id }, title: name };
  }
  async function contact(person: McpPerson, name: string, archived = false): Promise<void> {
    const response = await app.request(`/api/v1/households/${person.householdId}/contacts`, { method: "POST", headers: { authorization: `Bearer ${person.key}`, origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ name, kinds: ["other"], phone: "600123123" }) });
    const body = await response.text();
    expect(response.status, body).toBe(201);
    if (archived) await integrationDb().updateTable("core_contact").set({ archivedAt: new Date() }).where("id", "=", (JSON.parse(body) as { id: string }).id).execute();
  }
  const reminder = async (person: McpPerson, title: string) => {
    const response = await app.request(`/api/v1/households/${person.householdId}/reminders`, { method: "POST", headers: { authorization: `Bearer ${person.key}`, origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ title, dueDate: "2031-05-01" }) });
    expect(response.status, await response.text()).toBe(201);
  };

  it("RF-NUC-120: encuentra lo del núcleo sin distinguir tildes ni mayúsculas, con todas las palabras en cualquier orden, y solo lo vivo", async () => {
    const ana = await mcp.household({ modules: [], displayName: "Ánxela Núñez" });
    await contact(ana, "Fontanería Núñez");
    await contact(ana, "Núñez antiguo", true);
    await reminder(ana, "Llamar a NUÑEZ por la caldera");
    const output = await search(ana, "nunez");
    expect(titles(output, "core.members")).toEqual(["Ánxela Núñez"]);
    expect(titles(output, "core.contacts")).toEqual(["Fontanería Núñez"]);
    expect(titles(output, "core.reminders")).toEqual(["Llamar a NUÑEZ por la caldera"]);
    expect(output.errors).toEqual([]);
    expect(titles(await search(ana, "caldera núñez"), "core.reminders")).toHaveLength(1);
    // Ni un teléfono ni un comodín: se busca literal, y solo por el nombre.
    expect((await search(ana, "600123")).groups).toEqual([]);
    expect((await search(ana, "%%")).groups).toEqual([]);
    expect((await search(ana, "__")).groups).toEqual([]);
  });

  it("RF-NUC-120: con menos de 2 caracteres, 400; cinco por grupo y «ver más» solo si hay más", async () => {
    const ana = await mcp.household({ modules: [] });
    expect((await get(ana, urlOf(ana.householdId, " a "))).status).toBe(400);
    for (let index = 1; index <= 5; index += 1) await contact(ana, `Taller ${index}`);
    const five = (await search(ana, "taller")).groups[0];
    expect(five).toMatchObject({ id: "core.contacts", label: "Contactos", hasMore: false, moreHref: null });
    await contact(ana, "Taller 6");
    const six = (await search(ana, "taller")).groups[0];
    expect(six?.items).toHaveLength(5);
    expect(six).toMatchObject({ hasMore: true, moreHref: `/h/${ana.householdId}/contacts?q=taller` });
  });

  it("RF-NUC-122: aunque un proveedor devuelva de más, no sale (ni se cuenta) lo de otro hogar, otro módulo, un tipo desconocido o algo borrado", async () => {
    const ana = await mcp.household({ modules: ["vehicles"] });
    const eva = await mcp.household({ modules: ["vehicles"] });
    const mine = await vehicle(ana, "Coche rojo");
    const theirs = await vehicle(eva, "Coche ajeno");
    const ref = (moduleId: string, entityType: string) => ({ ref: { moduleId, entityType, entityId: mine.ref.entityId } as SearchHit["ref"], title: "Coche colado" });
    behavior = { hits: [theirs, ref("lists", "list"), ref("vehicles", "nave"), { ...mine, ref: { ...mine.ref, entityId: createId() } }, mine] };
    const output = await search(ana, "coche");
    expect(titles(output, "vehicles")).toEqual(["Coche rojo"]);
    expect(output.groups[0]).toMatchObject({ hasMore: false, moreHref: null, items: [{ href: `/h/${ana.householdId}/vehicles/${mine.ref.entityId}`, icon: "Car" }] });
    expect(JSON.stringify(output)).not.toMatch(/ajeno|colado/);
  });

  it("RF-NUC-122: un hogar ajeno responde el mismo 404 que uno que no existe; sin acceso al módulo o con él desactivado, su proveedor ni se consulta", async () => {
    const ana = await mcp.household({ modules: ["vehicles"] });
    const eva = await mcp.household({ modules: [] });
    const foreign = await get(eva, urlOf(ana.householdId, "coche"));
    expect(foreign.status).toBe(404);
    expect(foreign.body).toBe((await get(eva, urlOf(createId(), "coche"))).body);

    behavior = { fail: true };
    const luis = await mcp.join(ana.householdId, "MEMBER", "Luis");
    await integrationDb().insertInto("core_member_module_access").values({ householdId: ana.householdId, memberId: luis.memberId, moduleId: "vehicles", access: "NONE" }).execute();
    expect((await search(luis, "coche")).errors).toEqual([]);
    expect((await search(eva, "coche")).errors).toEqual([]);
    expect((await search(ana, "coche")).errors).toEqual([{ id: "vehicles", moduleId: "vehicles", code: "FAILED" }]);
  });

  it("RF-NUC-121: el proveedor que no responde a tiempo se omite y lo demás sale", async () => {
    const ana = await mcp.household({ modules: ["vehicles"] });
    await contact(ana, "Coche de línea");
    behavior = { slowMs: TIMEOUT_MS * 4 };
    const started = performance.now();
    const output = await search(ana, "coche");
    expect(performance.now() - started).toBeLessThan(TIMEOUT_MS * 3);
    expect(output.errors).toEqual([{ id: "vehicles", moduleId: "vehicles", code: "TIMEOUT" }]);
    expect(titles(output, "core.contacts")).toEqual(["Coche de línea"]);
  });

  it("RF-NUC-121: al vencer el plazo, la fuente que encadena consultas deja de hacerlas y no retiene su conexión", async () => {
    const ana = await mcp.household({ modules: ["vehicles"] });
    finishedQueries = 0;
    behavior = { slowQueries: 8 };
    const outputs = await Promise.all(Array.from({ length: 3 }, () => search(ana, "coche")));
    expect(outputs.map((output) => output.errors[0]?.code)).toEqual(["TIMEOUT", "TIMEOUT", "TIMEOUT"]);
    // Tres búsquedas de dos consultas como mucho: la segunda ya había empezado al vencer.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(finishedQueries).toBeLessThanOrEqual(6);
    // Y las siguientes búsquedas van bien: los huecos se han devuelto.
    behavior = { hits: [] };
    expect((await search(ana, "coche")).errors).toEqual([]);
  });

  it("RF-NUC-120: «ver más» de contactos lleva a una lista que encuentra lo mismo, con las palabras en cualquier orden", async () => {
    const ana = await mcp.household({ modules: [] });
    for (let index = 1; index <= 6; index += 1) await contact(ana, `Taller Pérez ${index}`);
    const group = (await search(ana, "perez taller")).groups[0];
    expect(group).toMatchObject({ hasMore: true, moreHref: `/h/${ana.householdId}/contacts?q=perez%20taller` });
    const list = await get(ana, `/api/v1/households/${ana.householdId}/contacts?q=perez%20taller`);
    expect((JSON.parse(list.body) as { items: unknown[] }).items).toHaveLength(6);
  });

  it("RF-NUC-120: el recordatorio de un suministro de mascota no sale: puede nombrar un fármaco", async () => {
    const ana = await mcp.household({ modules: ["pets"] });
    await reminder(ana, "Comprar apoquel");
    const own = await integrationDb().selectFrom("core_reminder").select("id").where("householdId", "=", ana.householdId).executeTakeFirstOrThrow();
    expect(titles(await search(ana, "apoquel"), "core.reminders")).toHaveLength(1);
    await integrationDb().updateTable("core_reminder").set({ refModule: "pets", refType: "supply", refId: createId() }).where("id", "=", own.id).execute();
    expect((await search(ana, "apoquel")).groups).toEqual([]);
  });

  it("RF-NUC-145 (core_search), RF-NUC-147: la herramienta devuelve lo mismo que la API; en un hogar ajeno, NOT_FOUND", async () => {
    const ana = await mcp.household({ modules: ["vehicles"] });
    const eva = await mcp.household({ modules: [] });
    behavior = { hits: [await vehicle(ana, "Furgoneta")] };
    const reply = await mcp.callTool<SearchQueryOutput>(ana.key, "core_search", { householdId: ana.householdId, query: "FURGONETA" });
    expect(reply.isError, JSON.stringify(reply.data)).toBe(false);
    expect(titles(reply.data, "vehicles")).toEqual(["Furgoneta"]);
    expect((await mcp.callTool(eva.key, "core_search", { householdId: ana.householdId, query: "furgoneta" })).code).toBe("NOT_FOUND");
  });
});
