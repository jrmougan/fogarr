import { generateRandomString } from "better-auth/crypto";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import type { BetterAuthPlugin } from "better-auth";
import { twoFactor } from "better-auth/plugins/two-factor";
import { createId } from "@fogarr/core/lib/ids";
import { getRootDb } from "@/core/db/root";
import { logger } from "@/core/kernel";
import { consumeRateLimit, TWO_FACTOR_USER_RULE } from "@/core/rate-limit";
import { TOTP_ISSUER, type TwoFactorCrypto } from "./crypto";
import { reportTwoFactorFailure, type SecondStepMethod } from "./failure-alert";
import { parseRecoveryCodeHashes } from "./recovery-codes";
import { normalizeTotpCode, TOTP_DIGITS, TOTP_PERIOD_SECONDS } from "./totp";

/** Nombre del plugin para la cookie del reto (`plugins/two-factor/constant.mjs`; no lo exporta). */
const CHALLENGE_COOKIE = "two_factor";
const CHALLENGE_PREFIX = "2fa-";
const CHALLENGE_SECONDS = 10 * 60;
/** No puede ser un código TOTP ni un hash: el plugin lo cuenta como un intento fallido. */
const NEVER_VALID = "-";

/** Cómo responde el plugin a un código que HA comprobado y no vale; un 429 o un reto muerto no lo son. */
const REJECTED_CODES: Readonly<Record<string, SecondStepMethod>> = { INVALID_CODE: "totp", INVALID_BACKUP_CODE: "recoveryCode" };

type MiddlewareContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** Usuario del reto de la petición, leído como lo lee el plugin; `null` si no hay un reto vivo. */
async function challengeUserId(ctx: MiddlewareContext): Promise<string | null> {
  const cookie = ctx.context.createAuthCookie(CHALLENGE_COOKIE);
  const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (!identifier || !identifier.startsWith(CHALLENGE_PREFIX)) return null;
  const challenge = await ctx.context.internalAdapter.findVerificationValue(identifier);
  return challenge && new Date(challenge.expiresAt).getTime() > Date.now() ? challenge.value : null;
}

/**
 * Cuenta de cada petición del segundo paso. La fija el `before` porque en el `after` el reto puede
 * no existir ya: lo gasta otra petición simultánea.
 */
const accountOf = new WeakMap<Request, string>();

/**
 * Usuario del reto, con un intento YA reservado para su cuenta; lanza 429 si no le quedan. Va
 * antes de mirar el código: el bloqueo del plugin no ve los fallos de peticiones simultáneas.
 */
async function reserveAttempt(ctx: MiddlewareContext): Promise<string | null> {
  const userId = await challengeUserId(ctx);
  if (!userId) return null;
  const verdict = await consumeRateLimit(`two-factor-user:${userId}`, TWO_FACTOR_USER_RULE, new Date());
  if (!verdict.allowed) {
    throw new APIError("TOO_MANY_REQUESTS", { code: "ACCOUNT_TEMPORARILY_LOCKED", message: "Too many attempts" }, { "Retry-After": String(verdict.retryAfterSeconds) });
  }
  if (ctx.request) accountOf.set(ctx.request, userId);
  return userId;
}

const codeOf = (ctx: MiddlewareContext): string => {
  const code = (ctx.body as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : "";
};
/** Cambia el código que recibe el plugin; el resto del cuerpo queda como estaba. */
const withCode = (ctx: MiddlewareContext, code: string) => ({ context: { body: { ...(ctx.body as object), code } } });

/**
 * Gasta el intervalo del código y devuelve el código normalizado, o `null` si no vale o ya se
 * usó. El `UPDATE` condicional es lo que decide: de dos peticiones simultáneas con el mismo
 * código, solo una cambia la fila.
 */
async function consumeTotp(crypto: TwoFactorCrypto, userId: string, code: string): Promise<string | null> {
  const root = getRootDb();
  const now = new Date();
  const row = await root
    .selectFrom("core_two_factor")
    .select(["id", "secret", "lockedUntil"])
    .where("userId", "=", userId)
    .where("verified", "=", true)
    .executeTakeFirst();
  // Con la cuenta bloqueada el plugin responde 429 sin mirar el código: no se gasta.
  if (!row || (row.lockedUntil && row.lockedUntil.getTime() > now.getTime())) return null;
  const step = crypto.matchTotpStep(await crypto.decryptSecret(row.secret), code, now);
  if (step === null) return null;
  const consumed = await root
    .updateTable("core_two_factor")
    .set({ lastUsedStep: step, updatedAt: now })
    .where("id", "=", row.id)
    .where("secret", "=", row.secret)
    .where((eb) => eb.or([eb("lastUsedStep", "is", null), eb("lastUsedStep", "<", step)]))
    .returning("id")
    .executeTakeFirst();
  return consumed ? normalizeTotpCode(code) : null;
}

/**
 * Deja la petición con el mismo reto que el plugin tras `/sign-in/email`: dos filas de
 * `core_verification` y su cookie firmada.
 */
async function startChallenge(ctx: MiddlewareContext, userId: string): Promise<void> {
  const cookie = ctx.context.createAuthCookie(CHALLENGE_COOKIE, { maxAge: CHALLENGE_SECONDS });
  const identifier = `${CHALLENGE_PREFIX}${generateRandomString(20)}`;
  const expiresAt = new Date(Date.now() + CHALLENGE_SECONDS * 1000);
  const challenge = await ctx.context.internalAdapter.createVerificationValue({ value: userId, identifier, expiresAt });
  const attempts = await ctx.context.internalAdapter.createVerificationValue({ value: "0", identifier: `2fa-attempts-${identifier}`, expiresAt });
  if (!challenge || !attempts) throw new Error("no se ha podido guardar el reto del segundo factor");
  await ctx.setSignedCookie(cookie.name, identifier, ctx.context.secret, cookie.attributes);
}

/** `/login` de la web pidiendo el segundo paso, con la ruta interna a la que iba el usuario. */
export function secondStepUrl(baseUrl: string, location: string | null): string {
  const login = new URL("/login", baseUrl);
  login.searchParams.set("twoFactor", "1");
  if (location && URL.canParse(location, baseUrl)) {
    const target = new URL(location, baseUrl);
    if (target.origin === login.origin && target.pathname !== "/" && target.pathname !== "/login") {
      login.searchParams.set("redirect", `${target.pathname}${target.search}${target.hash}`);
    }
  }
  return login.href;
}

function locationOf(returned: unknown): string | null {
  const headers = returned instanceof Response ? returned.headers : (returned as { headers?: HeadersInit } | null | undefined)?.headers;
  return headers ? new Headers(headers).get("location") : null;
}

/** Lo que al plugin le falta: un código TOTP de un solo uso, códigos hasheados y el reto tras el SSO. */
function ownHooks(crypto: TwoFactorCrypto): BetterAuthPlugin {
  return {
    id: "fogarr-two-factor",
    hooks: {
      before: [
        {
          matcher: (context) => context.path === "/two-factor/verify-totp",
          handler: createAuthMiddleware(async (ctx) => {
            const userId = await reserveAttempt(ctx);
            // Al plugin solo le llega un código que se haya podido gastar. Sin reto, responde él.
            return withCode(ctx, (userId && (await consumeTotp(crypto, userId, codeOf(ctx)))) || NEVER_VALID);
          }),
        },
        {
          matcher: (context) => context.path === "/two-factor/verify-backup-code",
          handler: createAuthMiddleware(async (ctx) => {
            const userId = await reserveAttempt(ctx);
            // SIEMPRE se hashea, también lo que ya parezca un hash: si no, quien leyera la tabla
            // podría entrar con lo que hay en ella.
            return withCode(ctx, userId ? crypto.hashRecoveryCode(userId, codeOf(ctx)) : NEVER_VALID);
          }),
        },
      ],
      after: [
        {
          matcher: (context) => context.path === "/two-factor/verify-totp" || context.path === "/two-factor/verify-backup-code",
          handler: createAuthMiddleware(async (ctx) => {
            const { returned } = ctx.context;
            const method = isAPIError(returned) ? REJECTED_CODES[String(returned.body?.code)] : undefined;
            const userId = ctx.request && accountOf.get(ctx.request);
            if (method && userId) reportTwoFactorFailure(userId, method);
          }),
        },
        {
          matcher: (context) => context.path === "/two-factor/verify-backup-code",
          handler: createAuthMiddleware(async (ctx) => {
            const userId = ctx.context.newSession?.user.id;
            if (!userId) return;
            try {
              // Sin `ip`: Better Auth no la conoce (la resuelve `@/core/http`).
              await getRootDb().insertInto("core_security_event").values({ id: createId(), userId, kind: "twoFactor.recoveryCodeUsed", createdAt: new Date() }).execute();
            } catch (err) {
              // El código ya está gastado: no anotar el suceso no puede dejar fuera al usuario.
              logger.error({ err, userId }, "no se ha podido anotar el uso de un código de recuperación");
            }
          }),
        },
        {
          // El plugin solo interviene tras la contraseña: la vuelta del SSO (RF-NUC-16) la cubre este.
          matcher: (context) => context.path === "/callback/:id",
          handler: createAuthMiddleware(async (ctx) => {
            const created = ctx.context.newSession;
            if (!created) return;
            try {
              const user = await getRootDb().selectFrom("core_user").select("twoFactorEnabled").where("id", "=", created.user.id).executeTakeFirst();
              if (user?.twoFactorEnabled === false) return;
              deleteSessionCookie(ctx, true);
              await ctx.context.internalAdapter.deleteSession(created.session.token);
              ctx.context.setNewSession(null);
              await startChallenge(ctx, created.user.id);
            } catch (err) {
              logger.error({ err }, "no se ha podido pedir el segundo factor tras el SSO");
              // Un `Error` corriente, nunca un `APIError`: Better Auth añadiría a este último las
              // cabeceras acumuladas, y entre ellas puede estar la cookie de la sesión.
              throw new Error("no se ha podido pedir el segundo factor", { cause: err });
            }
            throw ctx.redirect(secondStepUrl(ctx.context.options.baseURL as string, locationOf(ctx.context.returned)));
          }),
        },
      ],
    },
  };
}

export function twoFactorPlugins(crypto: TwoFactorCrypto): BetterAuthPlugin[] {
  const onlyHashes = async (json: string) => {
    parseRecoveryCodeHashes(json);
    return json;
  };
  return [
    twoFactor({
      twoFactorTable: "core_two_factor",
      issuer: TOTP_ISSUER,
      twoFactorCookieMaxAge: CHALLENGE_SECONDS,
      totpOptions: { digits: TOTP_DIGITS, period: TOTP_PERIOD_SECONDS },
      accountLockout: { enabled: true, maxFailedAttempts: 10, durationSeconds: 15 * 60 },
      // El plugin guarda y compara HASHES: nada que no tenga esa forma llega a la base de datos.
      backupCodeOptions: { storeBackupCodes: { encrypt: onlyHashes, decrypt: onlyHashes } },
    }),
    ownHooks(crypto),
  ];
}
