import { genericOAuth } from "better-auth/plugins";
import { getOAuthState } from "better-auth/api";
import { createId } from "@fogarr/core/lib/ids";
import { z } from "zod";
import { getRootDb } from "@/core/db/root";
import { logger } from "@/core/kernel";
import type { Auth } from "../auth";
import { canAccountSignIn } from "../disabled-account";
import { discover, type OidcDiscovery } from "./discovery";
import { fetchJson, OIDC_TIMEOUT_MS } from "./http";
import { accountIdOf, verifiedProfile } from "./identity";
import { SSO_PROVIDER_ID, SsoUnavailableError, type SsoHandlerDeps } from "./types";

/** Tras un fallo, cuánto se responde «no disponible» sin volver a preguntar al proveedor. */
export const RETRY_AFTER_MS = 5_000;

const tokenResponseSchema = z.object({ access_token: z.string().optional(), id_token: z.string().optional() });

/**
 * Canje del código, en lugar del que trae el plugin: con tiempo máximo y tope de tamaño, con la
 * autenticación de cliente que anuncia el proveedor, y sin entregar a Better Auth el token de
 * refresco, que no hace falta para nada.
 */
async function exchangeCode(
  { oidc }: SsoHandlerDeps,
  discovery: OidcDiscovery,
  data: { code: string; redirectURI: string; codeVerifier?: string | undefined },
  timeoutMs: number,
) {
  if (!data.codeVerifier) throw new Error("falta el verificador de PKCE");
  const form = new URLSearchParams({ grant_type: "authorization_code", code: data.code, redirect_uri: data.redirectURI, code_verifier: data.codeVerifier });
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/x-www-form-urlencoded" };
  const secret = oidc.clientSecret.reveal();
  if (discovery.tokenAuthMethod === "basic") {
    // RFC 6749, apartado 2.3.1: cada parte va codificada como en un formulario.
    const encode = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);
    headers["authorization"] = `Basic ${Buffer.from(`${encode(oidc.clientId)}:${encode(secret)}`).toString("base64")}`;
  } else {
    form.set("client_id", oidc.clientId);
    form.set("client_secret", secret);
  }
  const tokens = tokenResponseSchema.parse(await fetchJson(discovery.tokenEndpoint, { method: "POST", headers, body: form }, timeoutMs));
  return { accessToken: tokens.access_token, idToken: tokens.id_token };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, reason: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SsoUnavailableError(reason)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** En `core_account` solo queda el vínculo: ningún token del proveedor llega a la base de datos. */
const withoutTokens = async () => ({
  data: { accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null },
});

async function buildInstance(deps: SsoHandlerDeps, timeoutMs: number): Promise<Auth> {
  const { oidc } = deps;
  const discovery = await discover(oidc.issuer, timeoutMs);
  const auth = deps.build({
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: SSO_PROVIDER_ID,
            clientId: oidc.clientId,
            discoveryUrl: discovery.discoveryUrl,
            // Con cabeceras, el plugin solo sigue redirecciones dentro del mismo origen.
            discoveryHeaders: { accept: "application/json" },
            authorizationUrl: discovery.authorizationEndpoint,
            scopes: ["openid", "email", "profile"],
            pkce: true,
            requireIdTokenVerification: true,
            // Better Auth no crea usuarios: los crea `provision`, por el camino del registro.
            disableSignUp: true,
            disableImplicitSignUp: true,
            overrideUserInfo: false,
            getToken: (data) => exchangeCode(deps, discovery, data, timeoutMs),
            // `sub` es el del ID token: lo devuelve `verifiedProfile` y el plugin lo vuelve a comparar.
            accountSubject: ({ profile }) => accountIdOf(oidc.issuer, String(profile.sub)),
            getUserInfo: async (tokens) => {
              const profile = await verifiedProfile(tokens, { issuer: oidc.issuer, clientId: oidc.clientId, userinfoEndpoint: discovery.userinfoEndpoint, timeoutMs });
              if (!profile) return null;
              const raw = { sub: profile.sub, name: profile.name ?? undefined };
              const ownEmail = { email: profile.email ?? undefined, emailVerified: profile.emailVerified };
              // Vincular exige correo verificado e igual al de la cuenta: lo comprueba Better Auth.
              if ((await getOAuthState())?.link) return { ...raw, ...ownEmail };
              const identity = { accountId: accountIdOf(oidc.issuer, profile.sub), email: profile.email, emailVerified: profile.emailVerified, name: profile.name };
              let account: { email: string } | null;
              try {
                account = await deps.provision(identity, { autoRegister: oidc.autoRegister });
              } catch (error) {
                // Solo el código: el detalle de un error de PostgreSQL puede citar el correo.
                logger.error({ code: (error as { code?: unknown } | null)?.code ?? null }, "no se pudo resolver la cuenta de un inicio de sesión por SSO");
                return null;
              }
              // Se entra en la cuenta vinculada aunque el proveedor diga hoy otro correo; que el
              // de la cuenta esté verificado solo lo dice el proveedor si es el mismo.
              if (account) return { ...raw, email: account.email, emailVerified: profile.emailVerified && profile.email === account.email };
              // Sin verificar no se dice ni si existe una cuenta con ese correo.
              if (!profile.emailVerified) return { ...raw, email: undefined, emailVerified: false };
              return { ...raw, ...ownEmail };
            },
          },
        ],
      }),
    ],
    account: {
      // Ninguna cuenta existente se vincula sola, ni con el mismo correo verificado: hay que
      // entrar con la contraseña y vincularla desde la cuenta.
      accountLinking: { enabled: true, disableImplicitLinking: true, allowDifferentEmails: false, trustedProviders: [], updateUserInfoOnLink: false },
      updateAccountOnSignIn: false,
    },
    databaseHooks: {
      account: {
        create: {
          // Un vínculo empezado antes de desactivar la cuenta tampoco se completa después (RF-NUC-18).
          before: async (account) => ((await canAccountSignIn(account.userId)) ? withoutTokens() : false),
          after: async (account) => {
            if (account.providerId !== SSO_PROVIDER_ID) return;
            await getRootDb().insertInto("core_security_event").values({ id: createId(), userId: account.userId, kind: "sso.linked" }).execute();
          },
        },
        update: { before: withoutTokens },
      },
    },
    onAPIError: { errorURL: `${deps.publicUrl}/login` },
  });

  // El plugin ha vuelto a pedir el descubrimiento: se comprueba lo que ha quedado montado.
  const context = await withTimeout(auth.$context, timeoutMs, "el proveedor tarda demasiado en responder");
  const provider = context.socialProviders.find((candidate) => candidate.id === SSO_PROVIDER_ID);
  if (!provider?.idToken || "verify" in provider.idToken || provider.issuer !== oidc.issuer || provider.idToken.issuer !== oidc.issuer || !provider.requiresIdTokenNonce) {
    throw new SsoUnavailableError("no se ha podido preparar el proveedor con verificación del ID token");
  }
  // El plugin admitiría cualquier algoritmo que anuncie el documento.
  provider.idToken = { ...provider.idToken, algorithms: discovery.algorithms };
  return auth;
}

/**
 * Manejador de las rutas de SSO, sobre una instancia de Better Auth APARTE. Se prepara con la
 * primera petición, no al arrancar: un proveedor caído no retrasa ni impide que el servidor
 * arranque, y el inicio de sesión con contraseña ni se entera. Las peticiones simultáneas
 * comparten el intento; tras un fallo se vuelve a probar pasados `RETRY_AFTER_MS`.
 */
export function createSsoHandler(deps: SsoHandlerDeps, options: { timeoutMs?: number; now?: () => number } = {}): (request: Request) => Promise<Response> {
  const { timeoutMs = OIDC_TIMEOUT_MS, now = () => performance.now() } = options;
  let instance: Promise<Auth> | null = null;
  let failure: { error: SsoUnavailableError; at: number } | null = null;

  const prepare = () => {
    if (failure && now() - failure.at < RETRY_AFTER_MS) throw failure.error;
    instance ??= buildInstance(deps, timeoutMs).catch((cause: unknown) => {
      const error = cause instanceof SsoUnavailableError ? cause : new SsoUnavailableError("no se ha podido preparar el proveedor");
      failure = { error, at: now() };
      instance = null;
      throw error;
    });
    return instance;
  };
  return async (request) => (await prepare()).handler(request);
}
