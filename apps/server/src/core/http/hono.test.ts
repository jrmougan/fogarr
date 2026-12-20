import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { RuntimeEnv } from "@/core/config";
import { createTranslatorFactory } from "@/core/i18n";
import { moduleMessages } from "@/modules/messages";
import { createHttpPieces, loggablePath } from "./hono";

// Registro de peticiones: el token de un feed ICS va en la ruta y nunca se registra.

const TOKEN = `fgc_${"A".repeat(43)}`;

describe("loggablePath", () => {
  it("RF-NUC-105 (token fuera del registro): sustituye el token del feed, sea válido o no", () => {
    expect(loggablePath(`/api/v1/calendar/feed/${TOKEN}.ics`)).toBe("/api/v1/calendar/feed/[redactado]");
    expect(loggablePath("/api/v1/calendar/feed/cualquier-cosa/con/barras")).toBe("/api/v1/calendar/feed/[redactado]");
    expect(loggablePath(`/api/v1/Calendar//Feed/${TOKEN}`)).toBe("/api/v1/Calendar//Feed/[redactado]");
  });

  it("deja igual el resto de rutas, también la gestión de feeds", () => {
    for (const path of ["/api/v1/households/h1/calendar/feeds", "/api/v1/households/h1/calendar/feeds/f1", "/api/v1/households/h1/calendar", "/api/v1/meta"]) {
      expect(loggablePath(path)).toBe(path);
    }
  });
});

describe("requestLogger", () => {
  it("RF-NUC-105 (token fuera del registro): la petición de un feed se registra sin el token", async () => {
    const lines: Array<Record<string, unknown>> = [];
    const logger = { info: (payload: object) => void lines.push(payload as Record<string, unknown>), warn: () => {} };
    const env: RuntimeEnv = { port: 3000, webDir: "/nada", worker: "off", maxRequestBytes: 1024, isHttps: false, publicOrigin: "http://fogarr.test", trustProxy: false };
    const pieces = createHttpPieces({ env, logger, translator: await createTranslatorFactory(moduleMessages), defaultLocale: "es" });
    const app = new Hono();
    app.use("*", pieces.logger);
    app.get("/api/v1/calendar/feed/:token", (c) => c.text("BEGIN:VCALENDAR"));
    const response = await app.request(`/api/v1/calendar/feed/${TOKEN}.ics`);
    expect(response.status).toBe(200);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.["path"]).toBe("/api/v1/calendar/feed/[redactado]");
    expect(JSON.stringify(lines)).not.toContain(TOKEN);
  });
});
