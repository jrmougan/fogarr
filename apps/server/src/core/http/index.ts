// API pública de `@/core/http`: los módulos implementan su parte del contrato con `api`;
// `src/app.ts` monta el manejador y las piezas de Hono.
export { api, clientApiRevision, type HttpDeps, type InitialContext, type RequestContext } from "./api";
export { checkCsrf, type CsrfVerdict } from "./csrf";
export { createApiHandler, type ApiHandler, type ModuleRouters } from "./handler";
export { domainErrorMessage } from "./error-message";
export { IDEMPOTENT_REPLAYED_HEADER, requestFingerprint, runIdempotent } from "./idempotency";
export { createHealthHandler, type HealthHandler } from "./health";
export { createHttpPieces, type HttpPieces } from "./hono";
export { securityHeaders } from "./security-headers";
