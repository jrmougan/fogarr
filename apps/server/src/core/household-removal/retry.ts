const MAX_ATTEMPTS = 4;

const isDeadlock = (error: unknown) => (error as { code?: unknown } | null)?.code === "40P01";

/**
 * Repite una transacción ENTERA si PostgreSQL la elige como víctima de un interbloqueo. Borrar un hogar
 * recorre todas sus tablas y se cruza con cualquier escritura en curso, que las toma en otro orden.
 */
export async function retryOnDeadlock<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (!isDeadlock(error) || attempt >= MAX_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt + Math.random() * 30));
    }
  }
}
