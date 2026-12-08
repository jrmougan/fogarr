import { afterAll, describe, expect, it } from "vitest";
import { loadEnv } from "@/core/config";
import { integrationDatabaseAvailable } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Integración a través de `app.request`: el arranque REAL (`bootstrap` con el registro de
// módulos y el entorno) contra PostgreSQL real, sin abrir ningún puerto.

describe.skipIf(!integrationDatabaseAvailable())("servidor completo en memoria (PostgreSQL)", () => {
  let deps: Bootstrapped | undefined;

  async function app() {
    deps ??= await bootstrap(
      registry,
      loadEnv({
        ...process.env,
        FOGARR_URL: "http://fogarr.test",
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_INSTANCE_NAME: "Casa de integración",
        FOGARR_WORKER: "off",
      }),
    );
    return createApp(deps);
  }

  afterAll(async () => {
    await deps?.jobs.stop();
    await deps?.db.$disconnect();
  });

  it("la salud consulta la base de datos de verdad", async () => {
    const response = await (await app()).request("/api/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok", db: "ok" });
  });

  it("sirve el contrato con todos los módulos montados", async () => {
    const server = await app();
    const meta = await server.request("/api/v1/meta");
    expect(meta.status).toBe(200);
    expect(await meta.json()).toMatchObject({ app: "fogarr", instanceName: "Casa de integración" });
    // Rutas de hogar y de cada módulo: existen y exigen autenticación (aún no hay sesiones).
    for (const path of ["/api/v1/households/h1/modules", ...registry.descriptors.map((d) => `/api/v1/households/h1${d.routes.apiBasePath}`)]) {
      const response = await server.request(path);
      expect([401, 404], path).toContain(response.status);
    }
    expect((await server.request("/api/v1/households/h1/modules")).status).toBe(401);
    expect((await server.request("/api/v1/households/h1/lists/lists")).status).toBe(401);
  });
});
