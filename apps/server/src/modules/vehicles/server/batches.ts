/** Referencias por consulta del núcleo que las busca una a una: un coche de años tiene miles de repostajes. */
const BATCH_SIZE = 200;

/** `run` sobre los elementos, de tanda en tanda y en orden. */
export async function inBatches<T, R>(items: readonly T[], run: (batch: readonly T[]) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += BATCH_SIZE) results.push(await run(items.slice(start, start + BATCH_SIZE)));
  return results;
}
