import { logger } from "@/core/kernel";

export interface Kicker {
  kick(): void;
  stop(): void;
}

const kickers: Kicker[] = [];

/**
 * Pide a la cola que un trabajo de entrega pase YA, sin esperar a su cron. Varias veces, porque
 * `notify()` ocurre ANTES de que la transacción de quien avisa se confirme. Lo que se pierda lo
 * recoge el pase de cada minuto.
 */
export function createKicker(options: { job: string; enqueue: (job: string) => Promise<unknown>; delaysMs: () => readonly number[] }): Kicker {
  let timer: NodeJS.Timeout | undefined;
  let generation = 0;

  function schedule(mine: number, step: number): void {
    const delay = options.delaysMs()[step];
    if (delay === undefined) return;
    timer = setTimeout(() => {
      void options
        .enqueue(options.job)
        .catch((error: unknown) => {
          logger.warn({ job: options.job, err: error instanceof Error ? error.name : "Error" }, "no se ha podido encolar la entrega de avisos: la hará el pase de cada minuto");
        })
        .then(() => {
          if (mine === generation) schedule(mine, step + 1);
        });
    }, delay);
    timer.unref();
  }

  const kicker: Kicker = {
    kick() {
      generation += 1;
      clearTimeout(timer);
      schedule(generation, 0);
    },
    stop() {
      generation += 1;
      clearTimeout(timer);
      timer = undefined;
    },
  };
  kickers.push(kicker);
  return kicker;
}

/** Cancela los avisos a la cola programados (parada del proceso). Lo pendiente queda en la tabla. */
export function stopKicks(): void {
  for (const kicker of kickers) kicker.stop();
}
