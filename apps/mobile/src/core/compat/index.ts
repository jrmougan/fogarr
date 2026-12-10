// Negociación de versiones con `GET /api/v1/meta` (05-clientes-y-api.md, apartado 3.3).
import { createApiClient } from "@fogarr/api/client";
import { checkCompatibility, type CompatibilityVerdict } from "@fogarr/api/revision";
import type { ServerMeta } from "@fogarr/core/contract";
import { clientHeaders } from "@/core/api";

export type ProbeResult =
  | { status: "ok"; meta: ServerMeta }
  | { status: "incompatible"; verdict: Exclude<CompatibilityVerdict, "ok">; meta: ServerMeta }
  | { status: "not-fogarr" }
  | { status: "unreachable" };

/**
 * Comprueba que en la dirección hay un servidor de fogarr compatible, con el MISMO
 * cliente tipado que usa el resto de la aplicación.
 * El bloqueo lo decide `@/core/auth` (`blocked`) y lo enseña `(connect)/incompatible`; se
 * comprueba al conectar, al emparejar y en cada arranque, y un 426 lo activa en cualquier
 * momento. TODO(mobile/compat): revisión periódica con la aplicación abierta.
 */
export async function probeServer(apiUrl: string, fetchImpl?: typeof fetch): Promise<ProbeResult> {
  const client = createApiClient({ baseUrl: apiUrl, headers: clientHeaders, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  let meta: ServerMeta;
  try {
    meta = await client.core.meta.get({});
  } catch (error) {
    // Respondió algo que no es la API de fogarr (otra web, un 404, HTML…) o no respondió.
    const status = typeof error === "object" && error !== null && "status" in error ? Number(error.status) : 0;
    return status >= 400 && status < 500 ? { status: "not-fogarr" } : { status: "unreachable" };
  }
  if (meta.app !== "fogarr") return { status: "not-fogarr" };
  const verdict = checkCompatibility(meta.api);
  return verdict === "ok" ? { status: "ok", meta } : { status: "incompatible", verdict, meta };
}
