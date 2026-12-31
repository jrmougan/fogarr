import { implement, ORPCError } from "@orpc/server";
import { contract } from "@fogarr/api/contract";
import { MIN_CLIENT_REVISION } from "@fogarr/api/revision";
import type { RouteMeta } from "@fogarr/core/contract";
import { isDomainError, type ModuleDescriptor, type ModuleId } from "@fogarr/core/kernel";
import { InvalidCredentialError, type AuthService, type ResolveActor } from "@/core/auth";
import type { PublicConfig, Secret } from "@/core/config";
import type { LoadedHouseholdContext } from "@/core/households";
import { unstorableText } from "@/core/db";
import { pickLocale, type TranslatorFactory } from "@/core/i18n";
import { isReadOnlyActor, isWebSession, type Actor, type HouseholdContext, type ModuleLifecycle } from "@/core/kernel";
import { domainErrorMessage } from "./error-message";
import { IDEMPOTENT_REPLAYED_HEADER, readIdempotencyKey, requestFingerprint, runIdempotent } from "./idempotency";

/** Dependencias de la API. El manejador real usa las de producción; los tests, dobles. */
export interface HttpDeps {
  /** Único código que lee credenciales. Si renueva la sesión, añade la cookie a `responseHeaders`. */
  resolveActor: ResolveActor;
  /** Lo que el asistente de instalación y la cuenta (contraseña) necesitan de la autenticación. */
  auth: Pick<AuthService, "hashPassword" | "signIn" | "getSession" | "verifyPassword" | "twoFactor" | "ssoIssuer">;
  loadHouseholdContext(actor: Actor, householdId: string, now: Date): Promise<LoadedHouseholdContext>;
  /** ¿Administra la instancia, y está activa su cuenta? Leído de la base de datos en cada petición. */
  isInstanceAdmin(userId: string): Promise<boolean>;
  /** Traductor del servidor por idioma (`@/core/i18n`). */
  translator: TranslatorFactory;
  descriptors: readonly ModuleDescriptor[];
  /** `lifecycle` del manifiesto de servidor de un módulo, si lo declara (RF-NUC-57). */
  moduleLifecycle?: (moduleId: ModuleId) => ModuleLifecycle | undefined;
  config: PublicConfig;
  /** `FOGARR_URL` sin barra final: la dirección que el código QR dice a la aplicación. */
  publicUrl: string;
  /** `FOGARR_SETUP_TOKEN`, o `null`. Fuera de `config`, que es lo que puede ser público. */
  setupToken: Secret | null;
  now(): Date;
}

/** Lo que `src/app.ts` entrega al manejador en cada petición. */
export interface RequestContext {
  request: Request;
  /** IP del cliente (de la conexión, o de `X-Forwarded-For` con `FOGARR_TRUST_PROXY`). */
  clientIp: string | null;
  /** El de `X-Request-Id`: une la respuesta de un error inesperado con su línea del registro. */
  requestId?: string;
  /**
   * Cabeceras que `src/app.ts` añade a la respuesta: las `Set-Cookie` de la sesión (al
   * renovarla o al abrirla en el asistente). Un manejador de oRPC no ve la respuesta HTTP.
   */
  responseHeaders: Headers;
}

export interface InitialContext extends RequestContext {
  deps: HttpDeps;
}

/** Revisión de la API declarada por el cliente en `X-Fogarr-Client: mobile/1.6.0 (ios; build 57; api 14)`. */
export function clientApiRevision(header: string | null): number | null {
  const match = header ? /\bapi (\d+)\b/.exec(header) : null;
  return match?.[1] ? Number(match[1]) : null;
}

function householdIdOf(input: unknown): string | null {
  if (typeof input !== "object" || input === null || !("householdId" in input)) return null;
  return typeof input.householdId === "string" ? input.householdId : null;
}

const isForeignKeyViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === "23503";

/** ¿Ha dejado de existir para esta persona? Un fallo al mirarlo no tapa el error original. */
async function householdIsGone(deps: HttpDeps, actor: Actor, householdId: string): Promise<boolean> {
  try {
    await deps.loadHouseholdContext(actor, householdId, deps.now());
    return false;
  } catch (error) {
    return isDomainError(error) && error.status === 404;
  }
}

// oRPC copia el contexto al encadenar guardas, así que no puede ser un getter que lance:
// en las rutas sin hogar `ctx` es un objeto que lanza al leer cualquier propiedad.
const NO_HOUSEHOLD_CONTEXT = new Proxy({} as HouseholdContext, {
  get() {
    throw new Error("Esta ruta no tiene contexto de hogar");
  },
});

/**
 * Rutas de CUENTA (sin hogar en la URL) que admite una clave de API LIMITADA a un hogar: quién
 * soy y mis hogares, las dos recortadas a ese hogar. Cualquier otra ruta sin hogar responde
 * 403: una clave de un hogar no toca la cuenta ni crea hogares. Lista cerrada: una ruta de
 * cuenta nueva queda fuera hasta que alguien la añada aquí.
 */
export const SCOPED_API_KEY_ACCOUNT_ROUTES: readonly string[] = ["core.me.get", "core.households.list"];

/**
 * Procedimientos que NO son GET y aun así solo leen: los únicos que admite una clave de API de solo
 * lectura (RF-NUC-141). Lista cerrada: una ruta nueva queda fuera hasta que alguien la justifique aquí.
 *  - `entities.resolve`: traduce referencias a nombres; es POST porque lleva una lista.
 *  - `invites.preview`: dice qué es un enlace; es POST para que el token no vaya en la URL.
 * Fuera a propósito: `notifications.markRead` (marca, aunque su permiso acabe en `.read`),
 * `imports.preview` (parte de un alta), `receipts.scan` (guarda la lectura y gasta cuota).
 */
export const READ_ONLY_API_KEY_ROUTES: readonly string[] = ["core.entities.resolve", "core.invites.preview"];

const base = implement(contract).$context<InitialContext>();

/**
 * `api`: el contrato completo con la cadena ÚNICA de guardas que aplica a toda ruta a
 * partir de sus metadatos (05-clientes-y-api.md, apartado 2.3). Ningún módulo la reimplementa:
 *
 *   versión del cliente → actor → [administración] → [clave de solo lectura] → contexto de hogar → módulo activo → permiso
 *   → [límite de peticiones] → idempotencia → manejador → traducción de errores
 *
 * La comprobación de `Origin` (CSRF) de las peticiones con credenciales ambientales va
 * ANTES de esta cadena, en `csrfGuard` (`./csrf.ts`), montada en `src/app.ts`.
 *
 * La idempotencia (`Idempotency-Key`, `./idempotency.ts`) vale para los procedimientos
 * `offline: true` (RF-NUC-160); en los demás la cabecera se ignora y no se guarda nada.
 *
 * TODO(core/http): límite de peticiones genérico por metadatos. Ningún requisito del MVP
 * fija uno general: hoy cada servicio aplica el suyo con `@/core/rate-limit`, y el de las
 * claves de API (RF-NUC-148) lo aplica `resolveActor`.
 */
const guarded = base.use(async ({ context, next, procedure, path }, input) => {
  const { request, deps } = context;
  const meta = procedure["~orpc"].meta as RouteMeta;
  const locale = pickLocale({
    acceptLanguage: request.headers.get("accept-language"),
    fallback: deps.config.defaultLocale,
  });
  const t = deps.translator(locale);
  const fail = (code: string, status: number, data?: Record<string, unknown>) =>
    data
      ? new ORPCError(code, { status, message: t(`errors.${code}`), data })
      : new ORPCError(code, { status, message: t(`errors.${code}`) });

  // 1. Versión mínima del cliente.
  const revision = clientApiRevision(request.headers.get("x-fogarr-client"));
  if (revision !== null && revision < MIN_CLIENT_REVISION) throw fail("CLIENT_TOO_OLD", 426);

  // 2. Actor (sesión, credencial de dispositivo o clave de API).
  //    En una ruta pública, una credencial caducada, revocada o mal formada NO impide
  //    responder: la petición sigue como anónima. La aplicación envía su token en todas
  //    las peticiones y necesita leer `meta` para reconocer el servidor y negociar
  //    versiones precisamente cuando ese token ya no vale.
  let actor: Actor | null;
  try {
    actor = await deps.resolveActor(request, context.responseHeaders, context.clientIp);
  } catch (error) {
    if (!(error instanceof InvalidCredentialError)) throw error;
    if (!meta.public && !meta.admin) {
      if (error.reason === "rate-limited") context.responseHeaders.set("Retry-After", String(error.retryAfterSeconds));
      if (error.reason === "rate-limited") throw fail("RATE_LIMITED", 429, { retryAfterSeconds: error.retryAfterSeconds });
      throw error.reason === "revoked" ? fail("DEVICE_REVOKED", 401) : fail("UNAUTHORIZED", 401);
    }
    actor = null;
  }
  //    Administración de la instancia: solo la sesión web de un administrador activo. Con
  //    cualquier otra cosa (sin sesión, dispositivo, clave de API) la ruta NO EXISTE: 404 antes
  //    de mirar la entrada, para que ni un error de validación diga lo contrario (RF-NUC-67).
  if (meta.admin && !(actor && isWebSession(actor) && (await deps.isInstanceAdmin(actor.userId)))) throw fail("NOT_FOUND", 404);
  if (!actor && !meta.public) throw fail("UNAUTHORIZED", 401);
  //    Clave de API limitada a un hogar: fuera de él solo lee quién es y sus hogares.
  if (actor?.apiKey && actor.apiKey.householdId !== null && !meta.public && householdIdOf(input) === null && !SCOPED_API_KEY_ACCOUNT_ROUTES.includes(path.join("."))) {
    throw fail("FORBIDDEN", 403);
  }
  //    Clave de solo lectura: se mira el MÉTODO, no el permiso (hay escrituras propias sin permiso, o
  //    con uno `.read`). `requirePermission` es la segunda barrera.
  if (actor && isReadOnlyActor(actor) && procedure["~orpc"].route.method !== "GET" && !READ_ONLY_API_KEY_ROUTES.includes(path.join("."))) {
    throw fail("API_KEY_READ_ONLY", 403);
  }

  try {
    // 3. Contexto de hogar: pertenencia leída de la BD en cada petición (404 si no es miembro).
    let household: LoadedHouseholdContext | null = null;
    const householdId = householdIdOf(input);
    if (actor && householdId) {
      household = await deps.loadHouseholdContext(actor, householdId, deps.now());
    }
    if (!meta.public && meta.module && !household) throw fail("NOT_FOUND", 404);

    // 4. Módulo activo y 5. permiso. Un módulo inactivo responde 404, no 403.
    if (household && meta.module && meta.module !== "core") {
      const enabled = household.source.modules.some((row) => row.moduleId === meta.module && row.enabled);
      if (!enabled || deps.config.disabledModules.includes(meta.module)) throw fail("NOT_FOUND", 404);
    }
    //    Con rol suficiente en un hogar archivado, la escritura responde 409, no 403 (RF-NUC-25).
    if (household && meta.permission) {
      const denial = household.ctx.denial(meta.permission);
      if (denial === "archived") throw fail("HOUSEHOLD_NOT_WRITABLE", 409);
      if (denial === "readOnly") throw fail("API_KEY_READ_ONLY", 403);
      if (denial !== null) throw fail("FORBIDDEN", 403, { permission: meta.permission });
    }

    const loaded = household;
    return await next({
      context: {
        actor,
        locale,
        t,
        /** Datos con los que se construyó el contexto (solo para servicios del núcleo). */
        household: loaded,
        /** Contexto de hogar. Solo existe en rutas con `householdId`: en el resto, usarlo lanza. */
        ctx: loaded ? loaded.ctx : NO_HOUSEHOLD_CONTEXT,
      },
    });
  } catch (failure) {
    const error = unstorableText(failure) ?? failure;
    // 6. Traducción de errores de dominio. Nunca se devuelve un mensaje interno al cliente.
    if (isDomainError(error)) {
      const message = domainErrorMessage(t, error.code, meta.module);
      // Límite de peticiones: además de `data.retryAfterSeconds`, la cabecera estándar.
      const retryAfter = error.status === 429 ? Number(error.data?.["retryAfterSeconds"]) : Number.NaN;
      if (Number.isFinite(retryAfter) && retryAfter > 0) context.responseHeaders.set("Retry-After", String(Math.ceil(retryAfter)));
      throw error.data
        ? new ORPCError(error.code, { status: error.status, message, data: error.data })
        : new ORPCError(error.code, { status: error.status, message });
    }
    // El hogar se ha borrado mientras esta escritura esperaba (RF-NUC-28): 404, como cualquier petición posterior.
    const householdId = householdIdOf(input);
    if (actor && householdId && isForeignKeyViolation(error) && (await householdIsGone(deps, actor, householdId))) throw fail("NOT_FOUND", 404);
    // Lo inesperado lo registra y lo convierte en un 500 genérico `createApiHandler`.
    throw error;
  }
});

export const api = guarded.use(async ({ context, next, procedure, path }, input, output) => {
  const meta = procedure["~orpc"].meta as RouteMeta;
  const { actor, household } = context;
  // Solo los procedimientos `offline: true`, que son siempre de hogar, y solo con un actor
  // con cuenta: la respuesta guardada es de ESE usuario en ESE hogar.
  if (!meta.offline || !household || !actor?.userId) return next();
  const key = readIdempotencyKey(context.request.headers);
  if (key === null) return next();

  const route = path.join(".");
  const result = await runIdempotent(
    {
      db: household.ctx.db,
      actorUserId: actor.userId,
      route,
      key,
      fingerprint: await requestFingerprint(route, input),
      successStatus: procedure["~orpc"].route.successStatus ?? 200,
      now: context.deps.now,
    },
    async () => (await next()).output,
  );
  if (result.replayed) context.responseHeaders.set(IDEMPOTENT_REPLAYED_HEADER, "true");
  return output(result.output as never);
});
