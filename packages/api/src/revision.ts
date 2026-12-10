/**
 * Versionado de la API (05-clientes-y-api.md, apartado 3).
 *
 * `API_REVISION` sube en 1 en cada versión publicada que AÑADE algo al contrato; el cambio
 * se anota en `packages/api/CHANGES.md` y se regenera `openapi.json`.
 */
export const API_VERSION = 1;
export const API_REVISION = 23;

/**
 * El servidor más antiguo con el que esta aplicación sabe trabajar: la revisión 7, la del
 * emparejamiento de dispositivos (`devices.*`); sin ella la aplicación no puede ni vincularse.
 * Ningún servidor anterior se llegó a publicar. PENDIENTE DE CONFIRMAR por el mantenedor
 * (docs/cambios/2026-12-10-app-conexion-y-emparejamiento.md).
 */
export const MIN_SERVER_REVISION = 7;

/** El cliente más antiguo que este servidor acepta. Solo sube por un fallo de seguridad. */
export const MIN_CLIENT_REVISION = 1;

export type CompatibilityVerdict = "ok" | "server-too-old" | "client-too-old";

/** Negociación de versiones entre un cliente y el `meta` de un servidor (apartado 3.3). */
export function checkCompatibility(server: { revision: number; minClientRevision: number }): CompatibilityVerdict {
  if (server.revision < MIN_SERVER_REVISION) return "server-too-old";
  if (API_REVISION < server.minClientRevision) return "client-too-old";
  return "ok";
}
