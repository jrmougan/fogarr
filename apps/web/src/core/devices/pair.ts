import { pairRequestSchema, type PairRequest } from "@fogarr/core/contract";

/**
 * Lo que la aplicación pide en `/pair?challenge=…&state=…&device=…&platform=…` (RF-NUC-153),
 * leído de la cadena de consulta y validado con zod antes de enseñar nada. `null` si falta
 * algo, sobra un valor repetido o algo no tiene la forma esperada: la página no ofrece
 * entonces ningún botón. De la URL NO sale ningún destino: el retorno es siempre
 * `fogarr://pair` (`buildPairReturnUrl` de `@fogarr/core/kernel`).
 */
export function readPairRequest(search: string): PairRequest | null {
  const params = new URLSearchParams(search);
  const input: Record<string, string> = {};
  for (const name of ["challenge", "state", "device", "platform", "method"]) {
    const values = params.getAll(name);
    // Un parámetro repetido es ambiguo (¿cuál vería el usuario y cuál se enviaría?): no vale.
    if (values.length > 1) return null;
    if (values[0] !== undefined) input[name] = values[0];
  }
  const parsed = pairRequestSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}
