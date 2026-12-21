// Arnés de las pruebas de extremo a extremo de MCP (docs/spec/01-nucleo.md, RF-NUC-147): el
// cliente REAL del SDK contra la aplicación en memoria (`app.request`), con personas, hogares y
// claves de API en PostgreSQL. Lo usan `mcp-*.int.test.ts`.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createId } from "@fogarr/core/lib/ids";
import type { HouseholdStatus, MemberRole } from "@fogarr/core/kernel";
import { integrationDb } from "./integration";

export interface McpPerson {
  userId: string;
  memberId: string;
  householdId: string;
  /** Clave de API sin límite de hogar. */
  key: string;
}

export interface ToolReply<T = Record<string, unknown>> {
  isError: boolean;
  /** Código del error (`NOT_FOUND`, `FORBIDDEN`, `MODULE_DISABLED`…), o `null`. */
  code: string | null;
  /** La salida de la herramienta o, si falla, `{ error }`. */
  data: T;
}

type App = { request(url: string, init?: RequestInit): Response | Promise<Response> };

export function createMcpHarness(app: () => App) {
  /** Herramientas que han respondido BIEN al menos una vez en este fichero de pruebas. */
  const succeeded = new Set<string>();
  let keyCounter = 0;

  async function createKey(userId: string, options: { householdId?: string } = {}): Promise<string> {
    const key = `fgr_${randomBytes(32).toString("base64url")}`;
    keyCounter += 1;
    await integrationDb()
      .insertInto("core_api_key")
      .values({
        id: createId(),
        userId,
        name: `Prueba ${keyCounter}`,
        prefix: key.slice(0, 8),
        keyHash: createHash("sha256").update(key, "utf8").digest("hex"),
        scopeHouseholdId: options.householdId ?? null,
        expiresAt: new Date(Date.now() + 86_400_000),
        updatedAt: new Date(),
      })
      .execute();
    return key;
  }

  let joinTick = 0;
  /**
   * Una persona nueva con cuenta, miembro de ese hogar, y su clave de API. El `joinedAt` es
   * creciente: con el reloj de PostgreSQL, dos altas seguidas pueden caer en el mismo milisegundo y
   * entonces las ordena su `id`, que es aleatorio.
   */
  async function join(householdId: string, role: MemberRole = "MEMBER", displayName = "Prueba"): Promise<McpPerson> {
    const userId = createId();
    const memberId = createId();
    await integrationDb().insertInto("core_user").values({ id: userId, name: displayName, email: `mcp-${randomUUID()}@fogarr.test`, locale: "es" }).execute();
    joinTick += 1;
    await integrationDb()
      .insertInto("core_member")
      .values({ id: memberId, householdId, userId, displayName, role, joinedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, joinTick)) })
      .execute();
    return { userId, memberId, householdId, key: await createKey(userId) };
  }

  /** Un hogar con su `OWNER`. `modules`: los activados. */
  async function household(options: { name?: string; modules?: readonly string[]; displayName?: string } = {}): Promise<McpPerson> {
    const householdId = createId();
    await integrationDb()
      .insertInto("core_household")
      .values({ id: householdId, name: options.name ?? "Casa", type: "HOME", timezone: "Europe/Madrid", currency: "EUR", locale: "es" })
      .execute();
    const modules = options.modules ?? ["expenses", "lists"];
    if (modules.length > 0) {
      await integrationDb().insertInto("core_household_module").values(modules.map((moduleId) => ({ householdId, moduleId, enabled: true }))).execute();
    }
    return join(householdId, "OWNER", options.displayName ?? "Ana");
  }

  async function setModule(householdId: string, moduleId: string, enabled: boolean): Promise<void> {
    await integrationDb().updateTable("core_household_module").set({ enabled }).where("householdId", "=", householdId).where("moduleId", "=", moduleId).execute();
  }
  async function setStatus(householdId: string, status: HouseholdStatus): Promise<void> {
    await integrationDb().updateTable("core_household").set({ status }).where("id", "=", householdId).execute();
  }

  /** Cliente MCP conectado con esa clave (hace `initialize`). */
  async function connect(key: string): Promise<Client> {
    const client = new Client({ name: "prueba", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL("https://fogarr.test/api/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
      fetch: async (url, init) => app().request(String(url), init as RequestInit),
    });
    // El tipo del transporte del SDK no cumple `exactOptionalPropertyTypes`.
    await client.connect(transport as Parameters<Client["connect"]>[0]);
    return client;
  }

  /** Llama a una herramienta con un cliente nuevo y devuelve su JSON ya leído. */
  async function callTool<T = Record<string, unknown>>(key: string, name: string, args: Record<string, unknown> = {}): Promise<ToolReply<T>> {
    const client = await connect(key);
    try {
      const result = await client.callTool({ name, arguments: args });
      const content = result.content as Array<{ type: string; text?: string }>;
      const data = JSON.parse(content[0]?.text ?? "null") as T & { error?: { code: string } };
      const isError = result.isError === true;
      if (!isError) succeeded.add(name);
      return { isError, code: isError ? (data.error?.code ?? "?") : null, data };
    } finally {
      await client.close();
    }
  }

  /** Como `callTool`, pero falla la prueba si la herramienta devuelve un error. */
  async function ok<T = Record<string, unknown>>(key: string, name: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await callTool<T>(key, name, args);
    if (reply.isError) throw new Error(`${name}: ${JSON.stringify(reply.data)}`);
    return reply.data;
  }

  return { createKey, join, household, setModule, setStatus, connect, callTool, ok, succeeded };
}
