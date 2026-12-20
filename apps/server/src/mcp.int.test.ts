import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv, SERVER_VERSION } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness } from "@/core/testing/mcp";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Servidor MCP de extremo a extremo contra PostgreSQL REAL, con el cliente del SDK. Aquí, el
// protocolo, la credencial y las herramientas del núcleo; las de cada módulo, en
// `mcp-expenses.int.test.ts` y `mcp-lists.int.test.ts`.

const ORIGIN = "https://fogarr.test";

describe.skipIf(!integrationDatabaseAvailable())("servidor MCP: protocolo y núcleo (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-mcp-"));
  const mcp = createMcpHarness(() => app);

  const start = async () => {
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
  };
  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_mcp");
    await start();
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const LIST = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const post = (headers: Record<string, string>, body: unknown = LIST, method = "POST") =>
    app.request("/api/mcp", {
      method,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });
  const toolNames = async (key: string) => {
    const client = await mcp.connect(key);
    const { tools } = await client.listTools();
    await client.close();
    return tools;
  };

  it("RF-NUC-143: solo una clave de API vale; sin credencial, con cookie, con una credencial de dispositivo o con una clave falsa, el mismo 401", async () => {
    const attempts = [{}, { cookie: "__Secure-fogarr_session=algo" }, { authorization: "Bearer fgd_a_abc" }, { authorization: `Bearer fgr_${"a".repeat(43)}` }, { authorization: "Basic abc" }];
    for (const [index, headers] of attempts.entries()) {
      const response = await post({ "x-forwarded-for": `10.0.0.${index + 1}`, ...headers });
      expect(response.status, JSON.stringify(headers)).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED", status: 401 });
    }
    const ana = await mcp.household();
    const response = await post({ authorization: `Bearer ${ana.key}` });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await integrationDb().updateTable("core_api_key").set({ revokedAt: new Date(), revokedReason: "USER" }).where("userId", "=", ana.userId).execute();
    expect((await post({ authorization: `Bearer ${ana.key}` })).status).toBe(401);
  });

  it("RF-NUC-143 (bordes): otro origen 403, GET y DELETE 405, JSON roto y lotes 400", async () => {
    const { key } = await mcp.household();
    const authorization = `Bearer ${key}`;
    expect((await post({ authorization, origin: "https://otra.web" })).status).toBe(403);
    expect((await post({ authorization, origin: ORIGIN })).status).toBe(200);
    for (const method of ["GET", "DELETE"]) {
      const response = await post({ authorization }, undefined, method);
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
      expect((await post({ "x-forwarded-for": "10.0.1.1" }, undefined, method)).status).toBe(401);
    }
    expect((await post({ authorization }, "{roto")).status).toBe(400);
    expect((await post({ authorization }, [LIST, LIST])).status).toBe(400);
  });

  it("RF-NUC-143: sin estado: un cliente sigue funcionando tras reiniciar el servidor, sin volver a inicializarse", async () => {
    const { key } = await mcp.household();
    const client = await mcp.connect(key);
    await deps.jobs.stop();
    await start();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("core_ping");
    await client.close();
  });

  it("RF-NUC-144: tools/list: con clave sin límite, todas y con householdId obligatorio; limitada, solo las de sus módulos activos y householdId opcional", async () => {
    const ana = await mcp.household({ modules: ["expenses", "lists"] });
    const open = await toolNames(ana.key);
    expect(open.map((tool) => tool.name).sort()).toEqual([...deps.mcpToolNames].sort());
    for (const tool of open) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBeTypeOf("boolean");
      if (["core_ping", "core_list_households"].includes(tool.name)) continue;
      expect(tool.inputSchema.required, tool.name).toContain("householdId");
      expect(tool.inputSchema["additionalProperties"], tool.name).toBe(false);
    }
    await mcp.setModule(ana.householdId, "lists", false);
    const scoped = await toolNames(await mcp.createKey(ana.userId, { householdId: ana.householdId }));
    const names = scoped.map((tool) => tool.name);
    expect(names).toContain("core_ping");
    expect(names.some((name) => name.startsWith("lists_"))).toBe(false);
    expect(names.filter((name) => name.startsWith("expenses_"))).toEqual(open.map((tool) => tool.name).filter((name) => name.startsWith("expenses_")));
    for (const tool of scoped) expect(tool.inputSchema.required ?? [], tool.name).not.toContain("householdId");
  });

  it("RF-NUC-144: quien deja el hogar de su clave limitada no ve ninguna herramienta", async () => {
    const ana = await mcp.household();
    const luis = await mcp.join(ana.householdId, "MEMBER", "Luis");
    const scoped = await mcp.createKey(luis.userId, { householdId: ana.householdId });
    expect((await toolNames(scoped)).length).toBeGreaterThan(3);
    await integrationDb().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", luis.memberId).execute();
    expect(await toolNames(scoped)).toEqual([]);
  });

  it("RF-NUC-145: core_ping dice quién es, el límite de la clave y la versión", async () => {
    const ana = await mcp.household({ name: "Casa de Ana" });
    expect(await mcp.ok(ana.key, "core_ping")).toEqual({ user: { id: ana.userId, name: "Ana" }, keyScope: { household: null }, serverVersion: SERVER_VERSION });
    const scoped = await mcp.createKey(ana.userId, { householdId: ana.householdId });
    expect(await mcp.ok(scoped, "core_ping")).toMatchObject({ keyScope: { household: { id: ana.householdId, name: "Casa de Ana" } } });
  });

  it("RF-NUC-145: core_list_households: solo los míos, con mi rol y sus módulos activos; con clave limitada, solo el suyo", async () => {
    const ana = await mcp.household({ name: "Una", modules: ["lists"] });
    const other = await mcp.household({ name: "Otra" });
    await integrationDb().insertInto("core_member").values({ id: `${ana.memberId}b`, householdId: other.householdId, userId: ana.userId, displayName: "Ana", role: "LIMITED" }).execute();
    await mcp.household({ name: "Ajena" });
    const { items } = await mcp.ok<{ items: Array<{ id: string; role: string; status: string; modules: Array<{ id: string }> }> }>(ana.key, "core_list_households");
    expect(items.map((item) => [item.id, item.role, item.status, item.modules.map((module) => module.id)])).toEqual([
      [ana.householdId, "OWNER", "ACTIVE", ["lists"]],
      [other.householdId, "LIMITED", "ACTIVE", ["expenses", "lists"]],
    ]);
    const scoped = await mcp.createKey(ana.userId, { householdId: other.householdId });
    const limited = await mcp.ok<{ items: Array<{ id: string }> }>(scoped, "core_list_households");
    expect(limited.items.map((item) => item.id)).toEqual([other.householdId]);
  });

  it("RF-NUC-144, RF-NUC-145: core_get_household: miembros con su memberId; hogar ajeno o fuera del límite de la clave, el mismo NOT_FOUND que uno inexistente; con clave limitada, householdId sobra", async () => {
    const ana = await mcp.household();
    const luis = await mcp.join(ana.householdId, "LIMITED", "Luis");
    const stranger = await mcp.household();
    const detail = await mcp.ok(luis.key, "core_get_household", { householdId: ana.householdId });
    expect(detail).toMatchObject({
      id: ana.householdId,
      currency: "EUR",
      me: { memberId: luis.memberId, role: "LIMITED" },
      members: [
        { memberId: ana.memberId, name: "Ana", role: "OWNER" },
        { memberId: luis.memberId, name: "Luis", role: "LIMITED" },
      ],
    });
    const missing = await mcp.callTool(ana.key, "core_get_household", { householdId: "no-existe" });
    expect(missing.code).toBe("NOT_FOUND");
    expect(await mcp.callTool(stranger.key, "core_get_household", { householdId: ana.householdId })).toEqual(missing);

    // Ana es miembro de los dos hogares, pero su clave está limitada a uno.
    await integrationDb().insertInto("core_member").values({ id: `${ana.memberId}c`, householdId: stranger.householdId, userId: ana.userId, displayName: "Ana", role: "MEMBER" }).execute();
    const scoped = await mcp.createKey(ana.userId, { householdId: ana.householdId });
    expect(await mcp.callTool(scoped, "core_get_household", { householdId: stranger.householdId })).toEqual(missing);
    expect(await mcp.ok(scoped, "core_get_household")).toMatchObject({ id: ana.householdId });

    const invalid = await mcp.callTool(ana.key, "core_get_household", {});
    expect(invalid.code).toBe("VALIDATION_ERROR");
    expect(invalid.data).toMatchObject({ error: { data: { issues: [{ path: "householdId" }] } } });
  });

  it("RF-NUC-144: una herramienta que no existe es un error del protocolo", async () => {
    const ana = await mcp.household();
    await expect(mcp.callTool(ana.key, "core_no_existe")).rejects.toThrow(/desconocida/);
  });

  it("RF-NUC-148 (límite): 120 peticiones por minuto y CLAVE, entre la API y MCP; después 429 con Retry-After; otra clave de la misma persona sigue", async () => {
    const ana = await mcp.household();
    const row = await integrationDb().selectFrom("core_api_key").select("id").where("userId", "=", ana.userId).executeTakeFirstOrThrow();
    const minute = Math.floor(Date.now() / 60_000) * 60_000;
    // Esta ventana y la siguiente, por si el minuto cambia a mitad de la prueba.
    await integrationDb().insertInto("core_rate_limit").values([0, 60_000].map((offset) => ({ key: `api-key:${row.id}`, windowStart: new Date(minute + offset), count: 119 }))).execute();
    const authorization = `Bearer ${ana.key}`;
    expect((await post({ authorization })).status).toBe(200);
    const limited = await post({ authorization });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await limited.json()).toMatchObject({ code: "RATE_LIMITED" });
    const api = await app.request("/api/v1/me", { headers: { authorization } });
    expect(api.status).toBe(429);
    expect(Number(api.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await post({ authorization: `Bearer ${await mcp.createKey(ana.userId)}` })).status).toBe(200);
  });

  it("RF-NUC-147: cada herramienta registrada del núcleo se ha ejecutado de verdad en este fichero", () => {
    const core = deps.mcpToolNames.filter((name) => name.startsWith("core_"));
    expect(core.filter((name) => !mcp.succeeded.has(name))).toEqual([]);
  });
});
