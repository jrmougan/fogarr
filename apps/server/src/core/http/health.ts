/**
 * `GET /api/health`: `{ status, version, db }` sin autenticación. Fuera del contrato:
 * la usa `docker/healthcheck.js`.
 */
export function createHealthHandler(deps: { version: string; pingDb(): Promise<boolean> }) {
  return async function health(): Promise<Response> {
    const db = (await deps.pingDb()) ? "ok" : "down";
    return Response.json(
      { status: db === "ok" ? "ok" : "degraded", version: deps.version, db },
      { status: db === "ok" ? 200 : 503, headers: { "Cache-Control": "no-store" } },
    );
  };
}

export type HealthHandler = ReturnType<typeof createHealthHandler>;
