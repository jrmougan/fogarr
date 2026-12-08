/**
 * Parada ordenada del proceso (02-arquitectura-modular.md, apartado 2.1). `main.ts` la
 * conecta a `SIGTERM` y `SIGINT`.
 *
 * Es IDEMPOTENTE: por muchas señales que lleguen (Docker envía `SIGTERM`; un terminal,
 * `SIGINT` al grupo entero) los pasos se ejecutan una sola vez y todas las llamadas
 * reciben la misma promesa. Orden:
 *
 *   1. El servidor HTTP deja de aceptar conexiones y cierra las que están ociosas.
 *      `http.Server.close()` NO corta las peticiones en curso ni los flujos SSE: se les da
 *      un plazo (`graceMs`) y después se cierran todas (`closeAllConnections`).
 *   2. Los trabajos en curso terminan (`jobs.stop()`).
 *   3. Se desconecta la base de datos.
 *   4. `exit(0)`, o `exit(1)` si algún paso ha fallado.
 */
export interface ClosableServer {
  close(callback?: (error?: Error) => void): unknown;
  closeIdleConnections?(): void;
  closeAllConnections?(): void;
}

export interface ShutdownDeps {
  server: ClosableServer;
  jobs: { stop(): Promise<void> };
  db: { $disconnect(): Promise<void> };
  logger: { info(payload: object, message: string): void; error(payload: object, message: string): void };
  exit: (code: number) => void;
  /** Plazo para que terminen las peticiones en curso y los flujos SSE. Por defecto, 10 s. */
  graceMs?: number;
}

export function createShutdown({ server, jobs, db, logger, exit, graceMs = 10_000 }: ShutdownDeps) {
  let running: Promise<void> | undefined;

  const closeServer = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => server.closeAllConnections?.(), graceMs);
      // `close` solo informa de un error si el servidor ya no estaba a la escucha.
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
      server.closeIdleConnections?.();
    });

  async function run(signal: string): Promise<void> {
    logger.info({ signal }, "parada ordenada");
    let code = 0;
    for (const [step, action] of [
      ["http", closeServer],
      ["jobs", () => jobs.stop()],
      ["db", () => db.$disconnect()],
    ] as const) {
      try {
        await action();
      } catch (error) {
        code = 1;
        logger.error({ err: error, step }, "error durante la parada");
      }
    }
    exit(code);
  }

  return (signal: string): Promise<void> => (running ??= run(signal));
}
