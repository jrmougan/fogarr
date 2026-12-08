// Arranque del servidor: entrega al núcleo el registro de módulos y sus textos y devuelve
// las piezas que `main.ts` sirve. El núcleo no importa `@/modules/*`; lo recibe aquí
// (02-arquitectura-modular.md, apartado 3.5). No abre conexiones ni puertos.
import type { JobDef } from "@/core/kernel";
import { publicConfigOf, SERVER_VERSION, toRuntimeEnv, type Env } from "@/core/config";
import { resolveActor } from "@/core/auth";
import { disconnectRootDb, pingDb } from "@/core/db/root";
import { loadHouseholdContext } from "@/core/households";
import { createApiHandler, createHealthHandler, createHttpPieces, type ModuleRouters } from "@/core/http";
import { createTranslatorFactory } from "@/core/i18n";
import { createJobRunner, type JobRunner } from "@/core/jobs";
import { logger, type ModuleRegistry } from "@/core/kernel";
import { moduleMessages } from "@/modules/messages";
import type { AppDeps } from "./app";

export interface Bootstrapped extends AppDeps {
  registry: ModuleRegistry;
  jobs: JobRunner;
  db: { $disconnect(): Promise<void> };
}

/**
 * Monta los routers de los módulos en la API y prepara el resto de piezas.
 *
 * TODO(core): al implementar cada servicio, suscribir aquí los manejadores de eventos
 * (`consumes`), registrar los proveedores y las herramientas MCP de cada manifiesto, y
 * crear Better Auth (`auth`) y el servidor MCP (`mcp`).
 */
export async function bootstrap(registry: ModuleRegistry, env: Env): Promise<Bootstrapped> {
  const runtime = toRuntimeEnv(env);
  const config = publicConfigOf(env);
  const translator = await createTranslatorFactory(moduleMessages);

  const routers: ModuleRouters = Object.fromEntries(
    await Promise.all(
      registry.manifests.map(async (manifest) => [manifest.descriptor.id, await manifest.router()] as const),
    ),
  );
  const apiHandler = createApiHandler(
    {
      resolveActor,
      loadHouseholdContext: (actor, householdId, now) =>
        loadHouseholdContext(actor, householdId, {
          now,
          descriptors: registry.descriptors,
          disabledModules: config.disabledModules,
        }),
      translator,
      descriptors: registry.descriptors,
      config,
      now: () => new Date(),
    },
    routers,
    logger,
  );

  const jobs: JobDef[] = registry.manifests.flatMap((manifest) => manifest.jobs ?? []);
  return {
    registry,
    env: runtime,
    apiHandler,
    health: createHealthHandler({ version: SERVER_VERSION, pingDb }),
    http: createHttpPieces({ env: runtime, logger, translator, defaultLocale: config.defaultLocale }),
    jobs: createJobRunner(jobs, logger),
    db: { $disconnect: disconnectRootDb },
  };
}
