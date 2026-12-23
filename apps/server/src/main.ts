// SPDX-License-Identifier: AGPL-3.0-or-later
// Entrada del proceso del servidor: entorno → bootstrap → HTTP → trabajador → señales
// (02-arquitectura-modular.md, apartado 2.1). Es el único fichero que se ejecuta al cargarse.
import { serve } from "@hono/node-server";
import { settleTwoFactorFailures } from "@/core/auth";
import { EnvError, getEnv, SERVER_VERSION, setupCodeNotice, setupCodeOf, type Env } from "@/core/config";
import { createShutdown, logger } from "@/core/kernel";
import { getSetupStatus } from "@/core/setup";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap } from "./bootstrap";

/**
 * Mientras no haya cuentas, dice en cada arranque con qué código se completa el asistente (RF-NUC-03).
 * Texto plano y no `logger`: tiene que poder leerse y copiarse con cualquier `FOGARR_LOG_LEVEL`.
 */
async function announceSetupCode(env: Env): Promise<void> {
  const code = setupCodeOf(env);
  if (!code) return;
  try {
    const { required } = await getSetupStatus(code.secret);
    if (required) process.stdout.write(`[fogarr] ${setupCodeNotice(env, code)}\n`);
  } catch (error) {
    logger.warn({ err: error }, "no se ha podido comprobar si el asistente está completado; si pide el código de instalación, reinicia el servidor para verlo aquí");
  }
}

async function main(): Promise<void> {
  // Si falta algo obligatorio o un secreto es de ejemplo, el proceso no arranca.
  const env = getEnv();
  const deps = await bootstrap(registry, env);
  const app = createApp(deps);

  const server = serve({ fetch: app.fetch, port: deps.env.port, hostname: "0.0.0.0" }, (info) => {
    logger.info(
      { port: info.port, version: SERVER_VERSION, web: deps.env.webDir ?? "no se sirve (desarrollo: Vite)" },
      "servidor de fogarr a la escucha",
    );
    void announceSetupCode(env);
  });
  // La cola arranca DESPUÉS del HTTP y nunca lo tumba: si no puede arrancar, lo registra y lo
  // reintenta. Con `FOGARR_WORKER=off` este proceso solo encola; ejecuta `fogarr worker`.
  await deps.jobs.start({ work: deps.env.worker === "inline" });

  // Parada ordenada e idempotente: HTTP (con plazo para los flujos SSE), trabajos y base de datos.
  const shutdown = createShutdown({
    server,
    jobs: deps.jobs,
    db: {
      async close() {
        // Lo último que respondió el servidor puede estar aún anotándose.
        await settleTwoFactorFailures();
        await deps.db.close();
      },
    },
    logger,
    exit: (code) => process.exit(code),
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => void shutdown(signal));
  }
}

main().catch((error: unknown) => {
  if (error instanceof EnvError) {
    // Mensaje legible para quien instala: qué variable falta o es insegura.
    process.stderr.write(`[fogarr] ${error.message}\n`);
    process.exit(3);
  }
  logger.fatal({ err: error }, "el servidor no ha podido arrancar");
  process.exit(1);
});
