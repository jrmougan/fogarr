// SPDX-License-Identifier: AGPL-3.0-or-later
// Entrada del proceso del servidor: entorno → bootstrap → HTTP → trabajador → señales
// (02-arquitectura-modular.md, apartado 2.1). Es el único fichero que se ejecuta al cargarse.
import { serve } from "@hono/node-server";
import { settleTwoFactorFailures } from "@/core/auth";
import { EnvError, getEnv, openSetupWarning, SERVER_VERSION, type Env } from "@/core/config";
import { createShutdown, logger } from "@/core/kernel";
import { getSetupStatus } from "@/core/setup";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap } from "./bootstrap";

/** Asistente abierto a cualquiera (RF-NUC-03): solo avisa; si no se puede comprobar, el servidor sigue. */
async function warnAboutOpenSetup(env: Env): Promise<void> {
  try {
    const { required } = await getSetupStatus(env.FOGARR_SETUP_TOKEN ?? null);
    const warning = openSetupWarning(env, required);
    if (warning) logger.warn(warning);
  } catch (error) {
    logger.warn({ err: error }, "no se ha podido comprobar si el asistente de instalación está completado");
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
    void warnAboutOpenSetup(env);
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
