import { PgBoss } from "pg-boss";
import type { JobDef, JobHandler } from "@/core/kernel";
import { resolveJobOptions, validateJobs } from "./define";

/**
 * Ejecutor de trabajos sobre pg-boss (docs/decisiones/0009-trabajos-y-copias.md).
 *
 * - **Un solo `Pool`**: pg-boss no abre conexiones propias; ejecuta su SQL por el `Pool` del
 *   proceso (`getPool()` de `@/core/db/root`, que llega aquí como `pool`).
 * - **Esquema propio**: pg-boss instala y migra el esquema `pgboss` al arrancar. Las
 *   migraciones de fogarr (`fogarr migrate`) no lo conocen y los tipos generados lo excluyen.
 * - **Varios procesos**: un trabajo con `cron` usa una cola `exclusive` (como mucho una
 *   ejecución en cola o en curso), así que dos servidores contra la misma base de datos no lo
 *   ejecutan a la vez ni dos veces por la misma hora.
 * - **Fallos**: un manejador que lanza se reintenta con espera creciente y, agotados los
 *   reintentos, queda como `failed` en la cola. Nunca tumba el proceso.
 * - **Registros**: nombre, identificador e intento. Los datos del trabajo NO se registran.
 */
export interface JobQueueDb {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface JobLogger {
  info(payload: object, message: string): void;
  warn(payload: object, message: string): void;
  error(payload: object, message: string): void;
}

export type JobRunnerStatus = "stopped" | "starting" | "running" | "failed";

export interface JobRunner {
  /**
   * Arranca la cola. `work: true` (por defecto) ejecuta y programa los trabajos en este
   * proceso (`FOGARR_WORKER=inline` y `fogarr worker`); `work: false` solo permite encolar
   * (`FOGARR_WORKER=off`). NO rechaza: si la base de datos no deja arrancar la cola, se
   * registra el error y se reintenta en segundo plano; el resto del servidor sigue.
   */
  start(options?: { work?: boolean }): Promise<void>;
  /** Para con gracia: espera a los trabajos en curso hasta `stopTimeoutMs` y aborta su `signal`. */
  stop(): Promise<void>;
  /** Encola una ejecución. `null` si la cola no está en marcha o si un trabajo exclusivo ya está en cola. */
  enqueue(name: string, payload?: Record<string, unknown>): Promise<string | null>;
  status(): JobRunnerStatus;
  /** Trabajos declarados (núcleo y manifiestos de servidor). */
  readonly jobs: readonly JobDef[];
}

export interface JobRunnerOptions {
  jobs: readonly JobDef[];
  /** El `Pool` del proceso. Perezoso: crear el ejecutor no abre conexiones. */
  pool: () => JobQueueDb;
  logger: JobLogger;
  now?: () => Date;
  /** Zona horaria en la que se leen las expresiones cron. Por defecto, la del proceso (`TZ`). */
  timezone?: string;
  /** Plazo para los trabajos en curso al parar. Por defecto, 15 s. */
  stopTimeoutMs?: number;
  /** Espera entre intentos de arranque cuando la cola no puede arrancar. Por defecto, 30 s. */
  startRetryMs?: number;
  /** Cada cuánto mira cada cola si hay trabajo. Por defecto, 2 s. */
  pollingIntervalSeconds?: number;
  /** Cada cuánto comprueba pg-boss qué expresiones cron han vencido. Por defecto, el de pg-boss. */
  cronMonitorIntervalSeconds?: number;
  /** Esquema de PostgreSQL de pg-boss. */
  schema?: string;
}

export const JOBS_SCHEMA = "pgboss";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createJobRunner(options: JobRunnerOptions): JobRunner {
  const jobs = validateJobs(options.jobs);
  const { logger } = options;
  const now = options.now ?? (() => new Date());
  const schema = options.schema ?? JOBS_SCHEMA;
  const stopTimeoutMs = options.stopTimeoutMs ?? 15_000;
  const startRetryMs = options.startRetryMs ?? 30_000;
  const timezone = options.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  let status: JobRunnerStatus = "stopped";
  let boss: PgBoss | null = null;
  let wanted: { work: boolean } | null = null;
  let retryTimer: NodeJS.Timeout | undefined;
  let starting: Promise<void> | undefined;

  /** Los manejadores son perezosos: se cargan con la primera ejecución. */
  const handlers = new Map<string, Promise<JobHandler>>();
  const handlerOf = (def: JobDef) => {
    let handler = handlers.get(def.name);
    if (!handler) {
      handler = def.handler();
      handlers.set(def.name, handler);
      // Un fallo de carga no se queda guardado: el siguiente intento vuelve a cargar.
      handler.catch(() => handlers.delete(def.name));
    }
    return handler;
  };

  async function register(instance: PgBoss, work: boolean): Promise<void> {
    for (const def of jobs) {
      const resolved = resolveJobOptions(def);
      const queue = {
        retryLimit: resolved.retryLimit,
        retryDelay: resolved.retryDelaySeconds,
        retryBackoff: true,
        expireInSeconds: resolved.expireInSeconds,
      };
      // `createQueue` no cambia una cola que ya existe: las opciones se actualizan aparte
      // (la política no puede cambiarse después de crearla).
      await instance.createQueue(def.name, { ...queue, policy: resolved.exclusive ? "exclusive" : "standard" });
      await instance.updateQueue(def.name, queue);
      if (!work) continue;
      await instance.work(
        def.name,
        { includeMetadata: true, pollingIntervalSeconds: options.pollingIntervalSeconds ?? 2 },
        async ([job]) => {
          if (!job) return;
          const attempt = job.retryCount + 1;
          const startedAt = Date.now();
          try {
            const handler = await handlerOf(def);
            await handler(job.data, { id: job.id, attempt, signal: job.signal, now: now() });
            logger.info({ job: def.name, jobId: job.id, attempt, ms: Date.now() - startedAt }, "trabajo terminado");
          } catch (error) {
            // Solo el mensaje del error: ni los datos del trabajo ni el objeto entero.
            const final = job.retryCount >= job.retryLimit;
            const payload = { job: def.name, jobId: job.id, attempt, err: messageOf(error) };
            if (final) logger.error(payload, "trabajo fallido: reintentos agotados");
            else logger.warn(payload, "trabajo fallido: se reintentará");
            throw error;
          }
        },
      );
    }
    if (!work) return;
    // Programación: la de las definiciones, ni más ni menos. Un trabajo que deja de llevar
    // `cron` (o de existir) pierde su programación guardada.
    const scheduled = new Map(jobs.filter((def) => def.cron !== undefined).map((def) => [def.name, def]));
    for (const existing of await instance.getSchedules()) {
      if (!scheduled.has(existing.name)) await instance.unschedule(existing.name, existing.key);
    }
    for (const def of scheduled.values()) {
      await instance.schedule(def.name, def.cron as string, null, {
        tz: timezone,
        missed: resolveJobOptions(def).catchUp ? "once" : "skip",
      });
    }
  }

  async function attempt(work: boolean): Promise<void> {
    const pool = options.pool();
    const instance = new PgBoss({
      db: { executeSql: (text, values) => pool.query(text, values) },
      schema,
      // Sin trabajador no hay planificador ni mantenimiento: solo se encola.
      schedule: work,
      supervise: work,
      migrate: true,
      instanceName: work ? "fogarr-worker" : "fogarr-client",
      ...(options.cronMonitorIntervalSeconds ? { cronMonitorIntervalSeconds: options.cronMonitorIntervalSeconds } : {}),
    });
    // Sin este manejador, un error de fondo de pg-boss (la base de datos reiniciada) sería
    // un `error` sin oyente y tumbaría el proceso.
    instance.on("error", (error) => logger.error({ err: messageOf(error) }, "error de la cola de trabajos"));
    instance.on("warning", (warning) => logger.warn({ warning: warning.message }, "aviso de la cola de trabajos"));
    try {
      await instance.start();
      await register(instance, work);
    } catch (error) {
      await instance.stop({ graceful: false, close: false }).catch(() => {});
      throw error;
    }
    boss = instance;
    status = "running";
    logger.info(
      {
        mode: work ? "trabajador" : "solo encolar",
        jobs: jobs.length,
        scheduled: work ? jobs.filter((def) => def.cron !== undefined).map((def) => `${def.name} (${def.cron})`) : [],
        timezone,
      },
      "cola de trabajos en marcha",
    );
  }

  async function tryStart(): Promise<void> {
    if (!wanted || boss) return;
    status = "starting";
    try {
      await attempt(wanted.work);
    } catch (error) {
      if (!wanted) {
        status = "stopped";
        return;
      }
      status = "failed";
      logger.error(
        { err: messageOf(error), retryInSeconds: Math.round(startRetryMs / 1000) },
        "la cola de trabajos no ha podido arrancar: el servidor sigue sin trabajos en segundo plano y se reintentará",
      );
      retryTimer = setTimeout(() => {
        starting = tryStart();
      }, startRetryMs);
      retryTimer.unref();
    }
  }

  return {
    jobs,
    status: () => status,
    async start(startOptions = {}) {
      if (wanted) return starting;
      wanted = { work: startOptions.work ?? true };
      starting = tryStart();
      return starting;
    },
    async stop() {
      wanted = null;
      clearTimeout(retryTimer);
      retryTimer = undefined;
      await starting?.catch(() => {});
      const instance = boss;
      boss = null;
      status = "stopped";
      if (!instance) return;
      // `close: false`: el `Pool` es del proceso y lo cierra la parada ordenada, después.
      await instance.stop({ graceful: true, timeout: stopTimeoutMs, close: false });
      logger.info({}, "cola de trabajos parada");
    },
    async enqueue(name, payload) {
      if (!jobs.some((def) => def.name === name)) throw new Error(`Trabajo no declarado: ${name}`);
      if (!boss) return null;
      return boss.send(name, payload ?? null);
    },
  };
}
