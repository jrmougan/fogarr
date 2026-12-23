import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { ADMIN_STATE, SETUP_TOKEN } from "./e2e/support/account";

// Pruebas de extremo a extremo de la web contra el SERVIDOR REAL compilado, que sirve la
// web compilada (lo mismo que hace la imagen). Requiere `pnpm build` antes: lo hace
// `pnpm test:e2e` desde la raíz.
//
// Necesita un PostgreSQL con una base de datos MIGRADA y VACÍA (`DATABASE_URL` +
// `pnpm db:migrate`): el proyecto `setup` recorre primero el asistente de instalación y
// deja la sesión del administrador para los demás. Si la base de datos ya tiene usuarios
// de una ejecución anterior, el asistente se omite (con aviso) y solo se inicia sesión.
const PORT = Number(process.env["E2E_PORT"] ?? 3210);
const baseURL = `http://127.0.0.1:${PORT}`;
// Proveedor de OCR falso (`e2e/support/fake-ocr-server.mjs`): ninguna prueba llama a uno real.
const OCR_PORT = Number(process.env["E2E_OCR_PORT"] ?? 3211);
// Proveedor OIDC falso (`e2e/support/fake-oidc-server.mjs`): el SSO de estas pruebas.
const OIDC_PORT = Number(process.env["E2E_OIDC_PORT"] ?? 3212);
export const OIDC_ORIGIN = `http://127.0.0.1:${OIDC_PORT}`;
// Servidor de correo falso (`e2e/support/fake-smtp-server.mjs`): guarda lo que recibe y lo enseña por HTTP.
const SMTP_PORT = Number(process.env["E2E_SMTP_PORT"] ?? 3213);
const SMTP_HTTP_PORT = Number(process.env["E2E_SMTP_HTTP_PORT"] ?? 3214);
export const MAILS_ORIGIN = `http://127.0.0.1:${SMTP_HTTP_PORT}`;

/**
 * Entorno del servidor de estas pruebas. Lo comparte `e2e/core/account.spec.ts`, que lanza
 * la CLI compilada (`fogarr user reset-password`) contra la misma base de datos.
 */
export const SERVER_ENV = {
  NODE_ENV: "production",
  PORT: String(PORT),
  FOGARR_URL: baseURL,
  FOGARR_WEB_DIR: "dist",
  FOGARR_INSTANCE_NAME: "Casa de pruebas",
  FOGARR_LOG_LEVEL: "warn",
  // La dirección de las pruebas es http://127.0.0.1: sin esto la cookie de sesión
  // llevaría `Secure` y el navegador no la guardaría.
  FOGARR_INSECURE_COOKIES: "true",
  // Todas las pruebas salen de 127.0.0.1 y el inicio de sesión admite 10 intentos por IP:
  // una prueba que inicia sesión varias veces se presenta con su propia IP
  // (`X-Forwarded-For`), que el servidor solo acepta con esto.
  FOGARR_TRUST_PROXY: "true",
  // Los adjuntos de estas pruebas se guardan en una carpeta desechable (por defecto es `/data`).
  FOGARR_DATA_DIR: path.resolve(import.meta.dirname, "test-results/data"),
  // Lectura de tickets: el proveedor genérico, apuntando al servidor local de estas pruebas.
  FOGARR_OCR_PROVIDER: "openai-compatible",
  FOGARR_OCR_BASE_URL: `http://127.0.0.1:${OCR_PORT}/v1`,
  FOGARR_OCR_MODEL: "ticket-e2e",
  // SSO contra el proveedor falso; sin alta automática (el valor por defecto).
  FOGARR_OIDC_ISSUER: OIDC_ORIGIN,
  FOGARR_OIDC_CLIENT_ID: "fogarr-e2e",
  FOGARR_OIDC_CLIENT_SECRET: "e2e-oidc-secret",
  // Avisos push apagados: estas pruebas corren con el trabajador en el servidor y no deben
  // llamar nunca al servicio push de Expo (ningún dispositivo de aquí registra un token).
  FOGARR_PUSH: "off",
  // Correo hacia el servidor falso, que no cifra. Ninguna prueba envía correo de verdad.
  FOGARR_SMTP_URL: `smtp://127.0.0.1:${SMTP_PORT}`,
  FOGARR_SMTP_TLS: "off",
  FOGARR_MAIL_FROM: "fogarr <fogarr@fogarr.test>",
  // Código de instalación (RF-NUC-03): lo pide el asistente que recorre `auth.setup.ts`.
  FOGARR_SETUP_TOKEN: SETUP_TOKEN,
  // Valores solo para estas pruebas.
  FOGARR_SECRET: "e2e-0123456789abcdef0123456789abcdef0123456789",
  DATABASE_URL: process.env["DATABASE_URL"] ?? "postgresql://fogarr:e2e-only-0123456789@127.0.0.1:5432/fogarr_e2e",
};

export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  fullyParallel: true,
  forbidOnly: Boolean(process.env["CI"]),
  retries: process.env["CI"] ? 1 : 0,
  reporter: process.env["CI"] ? [["github"], ["list"]] : "list",
  use: { baseURL, trace: "retain-on-failure", locale: "es-ES" },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts$/, use: { ...devices["Desktop Chrome"] } },
    { name: "chromium", dependencies: ["setup"], use: { ...devices["Desktop Chrome"], storageState: ADMIN_STATE } },
    { name: "mobile", dependencies: ["setup"], use: { ...devices["Pixel 7"], storageState: ADMIN_STATE } },
  ],
  webServer: [
    {
      command: "node e2e/support/fake-ocr-server.mjs",
      url: `http://127.0.0.1:${OCR_PORT}/health`,
      reuseExistingServer: !process.env["CI"],
      timeout: 10_000,
      env: { E2E_OCR_PORT: String(OCR_PORT) },
    },
    {
      command: "node e2e/support/fake-oidc-server.mjs",
      url: `${OIDC_ORIGIN}/health`,
      reuseExistingServer: !process.env["CI"],
      timeout: 10_000,
      env: { E2E_OIDC_PORT: String(OIDC_PORT) },
    },
    {
      command: "node e2e/support/fake-smtp-server.mjs",
      url: `${MAILS_ORIGIN}/health`,
      reuseExistingServer: !process.env["CI"],
      timeout: 10_000,
      env: { E2E_SMTP_PORT: String(SMTP_PORT), E2E_SMTP_HTTP_PORT: String(SMTP_HTTP_PORT) },
    },
    {
      command: "node ../server/dist/main.js",
      url: `${baseURL}/api/v1/meta`,
      reuseExistingServer: !process.env["CI"],
      timeout: 30_000,
      env: SERVER_ENV,
    },
  ],
});
