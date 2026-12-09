import { betterAuth } from "better-auth";
import { createId } from "@fogarr/core/lib/ids";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@fogarr/core/contract";
import type { AuthEnv } from "@/core/config";
import { getPool, getRootDb } from "@/core/db/root";
import { logger } from "@/core/kernel";
import { createPasswordVerifier, hashPassword } from "./passwords";
import { SESSION_COOKIE, type WebSession } from "./resolve-actor";


/** Sesión de 30 días deslizante: se alarga, como mucho una vez al día, al usarla. */
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const SESSION_REFRESH_SECONDS = 24 * 60 * 60;

/**
 * Verificador ÚNICO de contraseñas: el que usa Better Auth al iniciar sesión y el que usa el
 * cambio de contraseña. scrypt para las nuevas y bcrypt para las heredadas de killbill, que
 * se re-hashean a scrypt al acertar.
 */
const verifyPassword = createPasswordVerifier({
  // Un hash bcrypt incluye su sal: identifica una sola cuenta.
  upgradeLegacyHash: async (oldHash, newHash) => {
    await getRootDb()
      .updateTable("core_account")
      .set({ password: newHash, updatedAt: new Date() })
      .where("providerId", "=", "credential")
      .where("password", "=", oldHash)
      .execute();
  },
  onUpgradeError: (error) => logger.warn({ err: error }, "no se pudo re-hashear una contraseña heredada"),
});

/**
 * Better Auth 1.7 sobre el MISMO `Pool` de `pg` que usa el servidor (su adaptador de Kysely
 * crea una instancia propia, sin el plugin de hogar) y sobre las tablas `core_*` de las
 * migraciones propias (03-tenancy-y-seguridad.md, apartado 5.1).
 *
 * Alcance deliberadamente estrecho: SOLO correo y contraseña, sin registro, sin proveedores
 * sociales y sin correo. De sus rutas solo se exponen las de `./http.ts`; el resto responde 404.
 */
export function createAuth(env: AuthEnv) {
  return betterAuth({
    appName: "fogarr",
    baseURL: env.publicUrl,
    basePath: "/api/auth",
    secret: env.secret,
    trustedOrigins: [env.publicOrigin],
    database: getPool(),
    telemetry: { enabled: false },
    // El límite de intentos es propio y persistente (`core_rate_limit`, en `./http.ts`); el de
    // Better Auth guarda los contadores en memoria y no vale con varias réplicas.
    rateLimit: { enabled: false },
    // Nunca se registran correos, contraseñas ni tokens: solo el texto fijo del mensaje.
    logger: {
      level: "error",
      disableColors: true,
      log: (level, message) => logger[level === "debug" ? "debug" : level]({ source: "better-auth" }, message),
    },
    emailAndPassword: {
      enabled: true,
      // Better Auth no crea cuentas: nacen por el camino propio de `@/core/users`.
      disableSignUp: true,
      autoSignIn: false,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      password: {
        hash: hashPassword,
        verify: verifyPassword,
      },
    },
    user: {
      modelName: "core_user",
      // Columna propia que `resolveActor` necesita junto a la sesión: una cuenta desactivada
      // no se autentica aunque su sesión siga viva. Nunca se acepta como entrada.
      additionalFields: { disabledAt: { type: "date", required: false, input: false } },
    },
    session: {
      modelName: "core_session",
      expiresIn: SESSION_SECONDS,
      updateAge: SESSION_REFRESH_SECONDS,
      // Sin caché en cookie: cada petición consulta `core_session`, así que cerrar o borrar
      // una sesión la invalida de inmediato.
      cookieCache: { enabled: false },
    },
    account: { modelName: "core_account", accountLinking: { enabled: false } },
    verification: { modelName: "core_verification" },
    advanced: {
      cookiePrefix: "fogarr",
      cookies: { session_token: { name: SESSION_COOKIE } },
      useSecureCookies: env.secureCookies,
      // `HttpOnly`, `SameSite=Lax`, `Path=/` y sin `Domain` (solo el anfitrión exacto).
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", path: "/" },
      // La IP del cliente la resuelve `@/core/http` (con `FOGARR_TRUST_PROXY`); Better Auth no
      // lee `X-Forwarded-For` por su cuenta.
      ipAddress: { disableIpTracking: true },
      database: {
        generateId: () => createId(),
        // El esquema es el de las migraciones propias y lo comprueba `auth.int.test.ts`.
        validateSchema: false,
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

/** Lo que el resto del núcleo usa de la autenticación, sin conocer Better Auth. */
export interface AuthService {
  /** Manejador `fetch` de Better Auth (lo envuelve `createAuthHttpHandler`). */
  handler(request: Request): Promise<Response>;
  /** Sesión de la cookie, validada contra `core_session`. */
  getSession(headers: Headers): Promise<WebSession | null>;
  hashPassword(password: string): Promise<string>;
  /**
   * ¿Es esta la contraseña de ese hash? Con el mismo verificador que el inicio de sesión
   * (scrypt, o bcrypt heredado). Nunca lanza: un hash mal formado es `false`.
   */
  verifyPassword(hash: string, password: string): Promise<boolean>;
  /**
   * Abre una sesión con correo y contraseña por el mismo camino que `/api/auth/sign-in/email`
   * y devuelve las cabeceras `Set-Cookie`. Lo usa el asistente de instalación.
   */
  signIn(email: string, password: string): Promise<string[]>;
}

export function createAuthService(env: AuthEnv): AuthService {
  const auth = createAuth(env);
  return {
    handler: (request) => auth.handler(request),
    async getSession(headers) {
      const result = await auth.api.getSession({ headers, returnHeaders: true });
      if (!result.response) return null;
      return {
        sessionId: result.response.session.id,
        userId: result.response.user.id,
        disabled: result.response.user.disabledAt != null,
        setCookies: result.headers.getSetCookie(),
      };
    },
    hashPassword,
    verifyPassword: (hash, password) => verifyPassword({ hash, password }),
    async signIn(email, password) {
      const result = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
      return result.headers.getSetCookie();
    },
  };
}
