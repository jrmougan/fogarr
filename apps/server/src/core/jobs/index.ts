// API pública de `@/core/jobs`: trabajos en segundo plano (pg-boss sobre PostgreSQL).
//
// TODO(core/jobs): PENDIENTE. Falta pg-boss: `defineJob`, planificador con cron,
// `forEachHousehold` y la entrega de eventos como trabajos (02-arquitectura-modular.md,
// apartado 6.11). Hoy existe solo el ciclo de vida que `src/main.ts` necesita (arrancar
// tras el HTTP, parar con gracia al recibir SIGTERM), con un trabajador que no hace nada.
import type { JobDef } from "@/core/kernel";

export interface JobRunner {
  /** Arranca el trabajador en este proceso (`FOGARR_WORKER=inline`) o con `fogarr worker`. */
  start(): Promise<void>;
  /** Para con gracia: deja terminar los trabajos en curso. */
  stop(): Promise<void>;
  /** Trabajos declarados por los manifiestos de servidor. */
  readonly jobs: readonly JobDef[];
}

export function createJobRunner(
  jobs: readonly JobDef[],
  logger: { info(payload: object, message: string): void },
): JobRunner {
  let running = false;
  return {
    jobs,
    async start() {
      if (running) return;
      running = true;
      logger.info({ jobs: jobs.length }, "trabajador de segundo plano: pendiente de implementar (no ejecuta trabajos)");
    },
    async stop() {
      running = false;
    },
  };
}
