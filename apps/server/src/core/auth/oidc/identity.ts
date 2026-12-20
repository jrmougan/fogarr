import { emailSchema } from "@fogarr/core/contract";
import { z } from "zod";
import { fetchJson } from "./http";

/** Lo que se guarda en `core_account.accountId`. El emisor no lleva `#` (lo exige el entorno). */
export const accountIdOf = (issuer: string, sub: string): string => `${issuer}#${sub}`;

const profileShape = {
  sub: z.string().min(1).max(255),
  email: z.unknown().optional(),
  email_verified: z.unknown().optional(),
  name: z.unknown().optional(),
};
const idTokenSchema = z.object({ ...profileShape, iss: z.string(), aud: z.union([z.string(), z.array(z.string())]), azp: z.unknown().optional() });
const userinfoSchema = z.object(profileShape);

export interface VerifiedProfile {
  sub: string;
  /** Normalizado como en el registro; `null` si falta o no es un correo. */
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

export interface IdentityOptions {
  issuer: string;
  clientId: string;
  userinfoEndpoint: string | null;
  timeoutMs?: number;
}

/** Contenido de un JWT cuya firma YA se ha comprobado, o `null` si no se entiende. */
function payloadOf(token: string): unknown {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as unknown;
  } catch {
    return null;
  }
}

/** Algunos proveedores dan `email_verified` como texto. Cualquier otra cosa es «no». */
const isTrue = (value: unknown) => value === true || value === "true";
const normalizeEmail = (value: unknown) => emailSchema.safeParse(value).data ?? null;

/**
 * Perfil de quien vuelve del proveedor, o `null` si no se puede dar por bueno.
 *
 * El plugin de Better Auth comprueba firma, emisor, audiencia, caducidad y `nonce` del ID token,
 * pero SOLO si viene uno: sin él se fiaría de `userinfo`, que no está ligado a este inicio de
 * sesión. Por eso aquí, sin ID token, no hay identidad.
 */
export async function verifiedProfile(tokens: { idToken?: string | undefined; accessToken?: string | undefined }, options: IdentityOptions): Promise<VerifiedProfile | null> {
  if (!tokens.idToken) return null;
  const claims = idTokenSchema.safeParse(payloadOf(tokens.idToken)).data;
  if (!claims || claims.iss !== options.issuer) return null;
  // Un token emitido para varios clientes tiene que decir que el autorizado es este.
  const audiences = [claims.aud].flat();
  if (!audiences.includes(options.clientId)) return null;
  if ((audiences.length > 1 || claims.azp !== undefined) && claims.azp !== options.clientId) return null;

  let source: z.infer<typeof userinfoSchema> = claims;
  let name = claims.name;
  if ((claims.email === undefined || claims.email_verified === undefined || !name) && options.userinfoEndpoint && tokens.accessToken) {
    const response = await fetchJson(options.userinfoEndpoint, { headers: { accept: "application/json", authorization: `Bearer ${tokens.accessToken}` } }, options.timeoutMs).catch(() => null);
    // Si `userinfo` falla se sigue con lo que diga el ID token: una cuenta ya vinculada entra
    // por su `sub`, sin correo. Si responde otra persona, no hay identidad.
    if (response !== null) {
      const extra = userinfoSchema.safeParse(response).data;
      if (extra?.sub !== claims.sub) return null;
      // El correo y su verificación salen SIEMPRE del mismo sitio: no se mezclan.
      if ((claims.email === undefined || claims.email_verified === undefined) && extra.email !== undefined) source = extra;
      name ||= extra.name;
    }
  }
  const email = normalizeEmail(source.email);
  return { sub: claims.sub, email, emailVerified: email !== null && isTrue(source.email_verified), name: typeof name === "string" ? name : null };
}
