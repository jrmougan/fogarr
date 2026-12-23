import { describe, expect, it, vi } from "vitest";
import type { AnyContractProcedure } from "@orpc/contract";
import { contract } from "@fogarr/api/contract";
import { createApiClient } from "@fogarr/api/client";
import { descriptors } from "@fogarr/api/descriptors";
import versionedOpenApi from "@fogarr/api/openapi.json";
import { API_REVISION } from "@fogarr/api/revision";
import { NotFoundError } from "@fogarr/core/kernel";
import { createTwoFactorCrypto, InvalidCredentialError } from "@/core/auth";
import { getPublicConfig } from "@/core/config";
import { createTranslatorFactory } from "@/core/i18n";
import type { Actor } from "@/core/kernel";
import { tenantDb } from "@/core/db";
import { createRecordingDb, makeActor, makeLoadedContext, TEST_NOW } from "@/core/testing";
import { moduleMessages } from "@/modules/messages";
import { registry } from "@/modules/registry";
import { createApp } from "@/app";
import { clientApiRevision, READ_ONLY_API_KEY_ROUTES, type HttpDeps } from "./api";
import { createApiHandler } from "./handler";
import { createHealthHandler } from "./health";
import { createHttpPieces } from "./hono";

// Pruebas de extremo a extremo de la API SIN base de datos ni red: la aplicación Hono real
// (`createApp`) en memoria, con el manejador real (contrato → guardas → servicio), dobles
// de autenticación y de contexto de hogar, y el cliente tipado compartido
// (`@fogarr/api/client`) hablando con ella por `fetch`.

// El detalle del hogar suma sus adjuntos y lee los ajustes de la instancia: aquí no hay base de datos.
vi.mock("@/core/attachments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/core/attachments")>()),
  attachmentUsageOf: async () => ({ usedBytes: 2048, quotaBytes: null }),
}));

const translator = await createTranslatorFactory(moduleMessages);
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const runtime = {
  port: 3000,
  webDir: null,
  worker: "off" as const,
  maxRequestBytes: 1024 * 1024,
  isHttps: false,
  publicOrigin: "http://fogarr.test",
  trustProxy: false,
};

function makeDeps(overrides: Partial<HttpDeps> = {}): HttpDeps {
  return {
    resolveActor: async () => null,
    isInstanceAdmin: async () => false,
    auth: { hashPassword: async () => "hash", signIn: async () => [], getSession: async () => null, verifyPassword: async () => false, twoFactor: createTwoFactorCrypto({ secret: "s", recoveryCodeKey: "r" }), ssoIssuer: null },
    loadHouseholdContext: async (_actor, householdId) => {
      if (householdId !== "house_1") throw new NotFoundError("Hogar no encontrado");
      return makeLoadedContext(descriptors);
    },
    translator,
    descriptors,
    config: getPublicConfig({ FOGARR_INSTANCE_NAME: "Casa de pruebas" }),
    publicUrl: "http://fogarr.test",
    setupToken: null,
    now: () => TEST_NOW,
    ...overrides,
  };
}

async function setup(overrides: Partial<HttpDeps> = {}, headers: Record<string, string> = {}) {
  const routers = Object.fromEntries(
    await Promise.all(registry.manifests.map(async (m) => [m.descriptor.id, await m.router()] as const)),
  );
  const app = createApp({
    env: runtime,
    apiHandler: createApiHandler(makeDeps(overrides), routers, silent),
    health: createHealthHandler({ version: "0.0.0-test", pingDb: async () => true }),
    http: createHttpPieces({ env: runtime, logger: silent, translator, defaultLocale: "es" }),
  });
  const handle = async (request: Request): Promise<Response> => app.request(request);
  const client = createApiClient({
    baseUrl: "http://fogarr.test/api/v1",
    fetch: (request, init) => handle(request instanceof Request ? request : new Request(request, init)),
    headers: () => headers,
  });
  return { handle, client };
}

const asUser = { resolveActor: async (): Promise<Actor> => makeActor() };

describe("GET /api/v1/meta", () => {
  it("es pública y devuelve identidad y versiones con el cliente tipado", async () => {
    const { client } = await setup();
    const meta = await client.core.meta.get({});
    expect(meta.app).toBe("fogarr");
    expect(meta.instanceName).toBe("Casa de pruebas");
    expect(meta.api.revision).toBe(API_REVISION);
    // RF-NUC-91: el canal push existe y `FOGARR_PUSH` vale `expo` por defecto.
    expect(meta.features.push).toBe("expo");
  });

  it("responde por HTTP en la ruta documentada, con la cabecera de revisión", async () => {
    const { handle } = await setup();
    const response = await handle(new Request("http://fogarr.test/api/v1/meta"));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-fogarr-api-revision")).toBe(String(API_REVISION));
    expect(((await response.json()) as { app: string }).app).toBe("fogarr");
  });

  it("sigue respondiendo aunque la petición traiga una credencial que ya no vale", async () => {
    // La aplicación envía su token en todas las peticiones: con uno caducado o revocado
    // tiene que poder leer `meta` igualmente (la ruta es pública).
    for (const reason of ["invalid", "revoked"] as const) {
      const { handle } = await setup({
        resolveActor: async () => {
          throw new InvalidCredentialError(reason);
        },
      });
      const response = await handle(
        new Request("http://fogarr.test/api/v1/meta", { headers: { authorization: "Bearer fgd_a_caducado" } }),
      );
      expect(response.status).toBe(200);
      expect(((await response.json()) as { app: string }).app).toBe("fogarr");
    }
  });

  it("rechaza a un cliente demasiado antiguo con 426", async () => {
    const { handle } = await setup();
    const response = await handle(
      new Request("http://fogarr.test/api/v1/meta", { headers: { "x-fogarr-client": "mobile/0.0.1 (ios; build 1; api 0)" } }),
    );
    expect(response.status).toBe(426);
  });
});

describe("GET /api/v1/households/{householdId}/modules", () => {
  it("exige autenticación (401)", async () => {
    const { handle, client } = await setup();
    const response = await handle(new Request("http://fogarr.test/api/v1/households/house_1/modules"));
    expect(response.status).toBe(401);
    await expect(client.core.modules.list({ householdId: "house_1" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("una credencial no válida es 401 aunque la ruta exista", async () => {
    const { handle } = await setup({
      resolveActor: async () => {
        throw new InvalidCredentialError();
      },
    });
    const response = await handle(
      new Request("http://fogarr.test/api/v1/households/house_1/modules", { headers: { authorization: "Bearer x" } }),
    );
    expect(response.status).toBe(401);
  });

  it("lista los módulos del hogar con nombre traducido y estado", async () => {
    const { client } = await setup(asUser, { "Accept-Language": "es" });
    const page = await client.core.modules.list({ householdId: "house_1" });
    expect(page.items.map((item) => item.id)).toEqual(["expenses", "lists", "pets", "vehicles", "maintenance"]);
    expect(page.items.find((item) => item.id === "expenses")).toMatchObject({ enabled: true, name: "Gastos", icon: "Receipt" });
    expect(page.items.find((item) => item.id === "pets")).toMatchObject({ enabled: false, name: "Mascotas" });
    expect(page.nextCursor).toBeNull();
  });

  it("no lista los módulos retirados en la instancia", async () => {
    const { client } = await setup({
      ...asUser,
      config: getPublicConfig({ FOGARR_DISABLED_MODULES: "vehicles" }),
    });
    const page = await client.core.modules.list({ householdId: "house_1" });
    expect(page.items.map((item) => item.id)).not.toContain("vehicles");
  });

  it("un hogar ajeno o inexistente responde 404, no 403", async () => {
    const { client } = await setup(asUser);
    await expect(client.core.modules.list({ householdId: "house_ajeno" })).rejects.toMatchObject({
      code: "NOT_FOUND",
      status: 404,
    });
  });
});

describe("GET /api/v1/households/{householdId}", () => {
  it("devuelve el hogar, el miembro y sus permisos efectivos", async () => {
    // El detalle lee el estado de los primeros pasos: hace falta un cliente que responda.
    const db = tenantDb(createRecordingDb().db, "house_1");
    const { client } = await setup({ ...asUser, loadHouseholdContext: async () => makeLoadedContext(descriptors, { db }) });
    const household = await client.core.households.get({ householdId: "house_1" });
    expect(household.member).toEqual({ id: "member_1", displayName: "Ana", role: "MEMBER" });
    expect(household.attachmentUsage).toEqual({ usedBytes: 2048, quotaBytes: null });
    expect(household.permissions).toContain("core.household.read");
    expect(household.permissions).not.toContain("core.household.delete");
    expect(household.permissions.some((key) => key.startsWith("expenses."))).toBe(true);
    // `pets` está inactivo en el hogar: ninguno de sus permisos es efectivo.
    expect(household.permissions.some((key) => key.startsWith("pets."))).toBe(false);
  });
});

describe("rutas de módulo", () => {
  it("un módulo inactivo en el hogar responde 404 antes de tocar el servicio", async () => {
    const { client } = await setup(asUser);
    await expect(client.pets.pets.list({ householdId: "house_1" })).rejects.toMatchObject({ status: 404 });
  });

  it("sin el permiso de la ruta responde 403", async () => {
    const { client } = await setup({
      ...asUser,
      loadHouseholdContext: async () =>
        makeLoadedContext(descriptors, { source: { moduleAccess: [{ moduleId: "expenses", access: "NONE" }] } }),
    });
    await expect(client.expenses.expenses.list({ householdId: "house_1" })).rejects.toMatchObject({ status: 403 });
  });

  it("con permiso llama al servicio, que consulta con el cliente acotado al hogar", async () => {
    const recording = createRecordingDb();
    const at = new Date("2026-12-10T10:00:00.000Z");
    // Las listas visibles, sus recuentos y los asignados con pendientes: tres consultas.
    recording.respondWith([
      {
        id: "list_1",
        householdId: "house_1",
        type: "SHOPPING",
        name: "Compra",
        description: null,
        icon: null,
        color: null,
        visibility: "HOUSEHOLD",
        ownerMemberId: null,
        sortOrder: 0,
        revision: 3,
        archivedAt: null,
        createdByMemberId: null,
        createdAt: at,
        updatedAt: at,
      },
    ]);
    recording.respondWith([{ listId: "list_1", itemCount: 2, checkedCount: 1, myPendingCount: 0 }]);
    recording.respondWith([]);
    const db = tenantDb(recording.db, "house_1");
    const { client } = await setup({
      ...asUser,
      loadHouseholdContext: async () => makeLoadedContext(descriptors, { db }),
    });
    const page = await client.lists.lists.list({ householdId: "house_1", limit: 10 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ id: "list_1", name: "Compra", itemCount: 2, checkedCount: 1, revision: 3 });
    // Todas las consultas, y todas sus tablas, van filtradas por el hogar del contexto.
    expect(recording.queries).toHaveLength(3);
    expect(recording.queries[0]?.sql).toContain(`(select * from "lists_list" where "householdId" = $`);
    for (const query of recording.queries.slice(1)) expect(query.sql).toContain(`(select * from "lists_item" where "householdId" = $`);
    for (const query of recording.queries) expect(query.parameters).toContain("house_1");
  });
});

describe("otros", () => {
  it("RF-NUC-149 (GET /api/v1/openapi.json): sirve, sin autenticación, el documento OpenAPI versionado tal cual, y responde 404 a rutas desconocidas", async () => {
    const { handle } = await setup();
    const openapi = await handle(new Request("http://fogarr.test/api/v1/openapi.json"));
    expect(openapi.status).toBe(200);
    expect(openapi.headers.get("content-type")).toContain("application/json");
    const served = (await openapi.json()) as { openapi: string; paths: Record<string, unknown>; "x-api-revision": number };
    expect(served).toEqual(versionedOpenApi);
    expect(served.openapi).toMatch(/^3\.1\./);
    expect(served["x-api-revision"]).toBe(API_REVISION);
    expect(served.paths["/meta"]).toBeDefined();
    expect((await handle(new Request("http://fogarr.test/api/v1/no-existe"))).status).toBe(404);
  });

  it("lee la revisión de la cabecera del cliente", () => {
    expect(clientApiRevision("mobile/1.6.0 (ios; build 57; api 14)")).toBe(14);
    expect(clientApiRevision("web/0.1.0")).toBeNull();
    expect(clientApiRevision(null)).toBeNull();
  });
});

describe("administración de la instancia (RF-NUC-67)", () => {
  const web = makeActor();
  const ask = (path: string, init: RequestInit = {}) => new Request(`http://fogarr.test/api/v1${path}`, init);
  const post = (body: string) => ({ method: "POST", headers: { "content-type": "application/json" }, body });

  it("RF-NUC-67 (sin descubrir): a quien no administra, a un dispositivo, a una clave de API y sin sesión, `/admin` no existe: ni con la entrada mal formada", async () => {
    const actors: Array<[string, () => Promise<Actor | null>]> = [
      ["sin sesión", async () => null],
      ["dispositivo de un administrador", async () => ({ ...web, deviceId: "device_1" })],
      ["clave de API de un administrador", async () => ({ ...web, kind: "api", apiKey: { id: "key_1", householdId: null, readOnly: false } }) as Actor],
    ];
    for (const [name, resolveActor] of actors) {
      const { handle } = await setup({ resolveActor, isInstanceAdmin: async () => true });
      expect((await handle(ask("/admin/status"))).status, name).toBe(404);
    }
    const { handle } = await setup({ resolveActor: async () => web, isInstanceAdmin: async () => false });
    for (const request of [ask("/admin/users"), ask("/admin/users?limit=nada"), ask("/admin/users", post("{esto no es JSON")), ask("/admin/users", post("{}")), ask("/admin/backups", post("{}"))]) {
      expect((await handle(request)).status).toBe(404);
    }
  });

  it("RF-NUC-67 (credencial): con cabecera Authorization no se consulta la credencial ni aunque la cookie sea de un administrador", async () => {
    let asked = 0;
    const { handle } = await setup({
      resolveActor: async () => {
        asked += 1;
        return web;
      },
      isInstanceAdmin: async () => true,
    });
    expect((await handle(ask("/admin/status", { headers: { authorization: "Bearer fgr_x" } }))).status).toBe(404);
    expect(asked).toBe(0);
  });

  it("RF-NUC-67: a un administrador sí le valida la entrada, y la respuesta no se guarda en ninguna caché", async () => {
    const { handle } = await setup({ resolveActor: async () => web, isInstanceAdmin: async () => true });
    const response = await handle(ask("/admin/users", post(JSON.stringify({ name: "" }))));
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("claves de API de solo lectura (RF-NUC-141)", () => {
  interface Route {
    name: string;
    method: string;
    path: string;
    admin: boolean;
  }
  const isProcedure = (value: unknown): value is AnyContractProcedure => typeof value === "object" && value !== null && "~orpc" in value;
  function routesOf(node: unknown, trail: string[] = []): Route[] {
    if (isProcedure(node)) {
      const { route, meta } = node["~orpc"];
      return [{ name: trail.join("."), method: route.method ?? "POST", path: route.path ?? "", admin: (meta as { admin?: boolean }).admin === true }];
    }
    if (typeof node !== "object" || node === null) return [];
    return Object.entries(node).flatMap(([key, child]) => routesOf(child, [...trail, key]));
  }
  const writes = routesOf(contract).filter((route) => route.method !== "GET");
  const ask = (route: Route) => {
    const path = route.path.replace("{householdId}", "house_1").replaceAll(/\{\w+\}/g, "id_de_prueba");
    return new Request(`http://fogarr.test/api/v1${path}`, { method: route.method, headers: { "content-type": "application/json", origin: "http://fogarr.test" }, ...(route.method === "DELETE" ? {} : { body: "{}" }) });
  };
  const withKey = (readOnly: unknown) => ({ resolveActor: async () => ({ ...makeActor(), kind: "api", apiKey: { id: "key_1", householdId: null, readOnly } }) as Actor });

  it("RF-NUC-141 (barrera por método): de TODO el contrato, lo que no es GET responde 403 API_KEY_READ_ONLY, salvo la lista cerrada; un valor desconocido también cierra", async () => {
    expect(writes.length).toBeGreaterThan(150);
    for (const readOnly of [true, undefined]) {
      const { handle } = await setup(withKey(readOnly));
      for (const route of writes) {
        if (READ_ONLY_API_KEY_ROUTES.includes(route.name)) continue;
        const response = await handle(ask(route));
        const body = (await response.json()) as { code?: string };
        // `/admin` no existe para ninguna clave.
        expect({ name: route.name, status: response.status, code: body.code }).toEqual({ name: route.name, status: route.admin ? 404 : 403, code: route.admin ? "NOT_FOUND" : "API_KEY_READ_ONLY" });
      }
    }
  });

  it("RF-NUC-141 (excepciones): la lista cerrada nombra rutas que existen y ninguna escribe", () => {
    expect(READ_ONLY_API_KEY_ROUTES).toEqual(["core.entities.resolve", "core.invites.preview"]);
    for (const name of READ_ONLY_API_KEY_ROUTES) expect(writes.map((route) => route.name)).toContain(name);
    expect(READ_ONLY_API_KEY_ROUTES).not.toContain("core.notifications.markRead");
  });
});
