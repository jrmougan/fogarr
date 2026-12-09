// `fogarr worker`: ejecuta los trabajos en segundo plano en un proceso aparte, con la misma
// imagen que el servidor (01-stack.md, apartado 5). Es para quien arranca el servidor con
// `FOGARR_WORKER=off`; con el valor por defecto (`inline`) los ejecuta el propio servidor y
// esta orden no hace falta (dos trabajadores a la vez son seguros: no duplican trabajos).
import { EnvError, getEnv, SERVER_VERSION } from "@/core/config";
import { logger } from "@/core/kernel";
import { registry } from "@/modules/registry";
import { bootstrap } from "../../src/bootstrap";

export async function workerCommand(): Promise<number> {
  let env;
  try {
    env = getEnv();
  } catch (error) {
    if (!(error instanceof EnvError)) throw error;
    console.error(error.message);
    return 3;
  }
  const deps = await bootstrap(registry, env);
  await deps.jobs.start({ work: true });
  logger.info({ version: SERVER_VERSION, jobs: deps.jobs.jobs.length }, "trabajador de fogarr en marcha");

  // Espera a la señal de parada; los trabajos en curso tienen su plazo para terminar. El
  // temporizador mantiene vivo el proceso aunque la cola aún no haya podido arrancar.
  const keepAlive = setInterval(() => {}, 60_000);
  const signal = await new Promise<string>((resolve) => {
    for (const name of ["SIGTERM", "SIGINT"] as const) process.once(name, () => resolve(name));
  });
  clearInterval(keepAlive);
  logger.info({ signal }, "parada ordenada");
  let code = 0;
  for (const [step, action] of [
    ["jobs", () => deps.jobs.stop()],
    ["db", () => deps.db.close()],
  ] as const) {
    try {
      await action();
    } catch (error) {
      code = 1;
      logger.error({ err: error instanceof Error ? error.message : String(error), step }, "error durante la parada");
    }
  }
  return code;
}
