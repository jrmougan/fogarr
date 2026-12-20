import { z } from "zod";
import { fetchJson, OidcHttpError } from "./http";
import { SsoUnavailableError } from "./types";

// Descubrimiento PROPIO, antes de entregar el proveedor a Better Auth: su plugin acepta el
// emisor que diga el documento, sea o no el configurado, y sigue redirecciones.

/** Firmas asimétricas. Ni `none` ni HS*: con esas, quien tenga el secreto del cliente firma. */
const ASYMMETRIC_ALGORITHMS: ReadonlySet<string> = new Set(["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA", "Ed25519"]);

const documentSchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  jwks_uri: z.string(),
  userinfo_endpoint: z.string().optional(),
  id_token_signing_alg_values_supported: z.array(z.string()),
  // Sin ella, el estándar manda `client_secret_basic`.
  token_endpoint_auth_methods_supported: z.array(z.string()).default(["client_secret_basic"]),
});

export interface OidcDiscovery {
  discoveryUrl: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string | null;
  /** Algoritmos que se admiten en el ID token: los asimétricos de los que anuncia. */
  algorithms: string[];
  tokenAuthMethod: "basic" | "post";
}

/** El estándar quita la barra final del emisor ANTES de añadir la ruta; el emisor no se toca. */
export function discoveryUrlOf(issuer: string): string {
  return `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;
}

/** Comprueba el documento contra el emisor configurado. Los motivos nunca citan su contenido. */
export function parseDiscovery(value: unknown, issuer: string): OidcDiscovery {
  const parsed = documentSchema.safeParse(value);
  if (!parsed.success) {
    throw new SsoUnavailableError(`al descubrimiento le falta o le sobra algo: ${parsed.error.issues.map((issue) => issue.path.join(".") || "documento").join(", ")}`);
  }
  const document = parsed.data;
  // Sin normalizar: una barra de más ya es otro emisor.
  if (document.issuer !== issuer) throw new SsoUnavailableError("el emisor del descubrimiento no es exactamente FOGARR_OIDC_ISSUER");
  const secure = issuer.startsWith("https:");
  for (const name of ["authorization_endpoint", "token_endpoint", "jwks_uri", "userinfo_endpoint"] as const) {
    const endpoint = document[name];
    if (endpoint === undefined) continue;
    const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
    if (!url || !(url.protocol === "https:" || (!secure && url.protocol === "http:")) || url.username || url.password) {
      throw new SsoUnavailableError(`la dirección ${name} del descubrimiento no es válida${secure ? " o no es https" : ""}`);
    }
  }
  const algorithms = document.id_token_signing_alg_values_supported.filter((name) => ASYMMETRIC_ALGORITHMS.has(name));
  if (algorithms.length === 0) throw new SsoUnavailableError("el proveedor no firma los ID token con un algoritmo asimétrico");
  const methods = document.token_endpoint_auth_methods_supported;
  const tokenAuthMethod = methods.includes("client_secret_basic") ? "basic" : methods.includes("client_secret_post") ? "post" : null;
  if (!tokenAuthMethod) throw new SsoUnavailableError("el proveedor no admite client_secret_basic ni client_secret_post");
  return {
    discoveryUrl: discoveryUrlOf(issuer),
    authorizationEndpoint: document.authorization_endpoint,
    tokenEndpoint: document.token_endpoint,
    userinfoEndpoint: document.userinfo_endpoint ?? null,
    algorithms,
    tokenAuthMethod,
  };
}

export async function discover(issuer: string, timeoutMs?: number): Promise<OidcDiscovery> {
  let value: unknown;
  try {
    value = await fetchJson(discoveryUrlOf(issuer), { headers: { accept: "application/json" } }, timeoutMs);
  } catch (error) {
    throw new SsoUnavailableError(`el descubrimiento ha fallado (${error instanceof OidcHttpError ? error.code : "ERROR"})`);
  }
  return parseDiscovery(value, issuer);
}
