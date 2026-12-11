/**
 * Procesa `items` con `visit`, con como mucho `limit` llamadas en vuelo a la vez, y termina
 * cuando han acabado todas.
 *
 * Es para los recorridos de las pruebas de integración que lanzan cientos o miles de
 * peticiones independientes (por ejemplo, TODAS las rutas de hogar del contrato con varias
 * credenciales ajenas): esperarlas en fila convierte cada recorrido en miles de idas y
 * vueltas a PostgreSQL una detrás de otra, y con la máquina cargada cada una se alarga hasta
 * agotar el plazo de la prueba. Solo sirve si el resultado de una llamada no depende del
 * orden ni de las demás.
 *
 * Si una llamada falla, no se empieza ninguna más, se espera a las que ya estaban en vuelo y
 * se propaga el PRIMER error: cuando la promesa se rechaza no queda ninguna petición viva que
 * pueda tocar la base de datos de la prueba siguiente.
 */
export async function forEachConcurrently<T>(items: readonly T[], limit: number, visit: (item: T, index: number) => Promise<void>): Promise<void> {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`límite de concurrencia no válido: ${limit}`);
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async (): Promise<void> => {
    while (failure === null && next < items.length) {
      const index = next;
      next += 1;
      try {
        await visit(items[index] as T, index);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure !== null) throw (failure as { error: unknown }).error;
}
