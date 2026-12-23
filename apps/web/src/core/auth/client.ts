// Cliente de Better Auth: SOLO para iniciar y cerrar sesión, incluidos el segundo paso
// (RF-NUC-15) y el SSO (RF-NUC-16): las únicas rutas de Better Auth que el servidor expone.
// Todo lo demás, incluida la sesión actual (`GET /api/v1/me`) y la gestión del segundo
// factor, va por el cliente del contrato.
import { createAuthClient } from "better-auth/react";
import { errorCode as codeOf, errorText, isServerFailure, wrongAddressText } from "@/core/api";

const authClient = createAuthClient({ baseURL: window.location.origin, basePath: "/api/auth" });

/** `message`: el aviso del servidor, ya traducido: su fallo, o que fogarr está abierto en una dirección que no es la suya. */
interface Failed<Reason extends string> {
  ok: false;
  reason: Reason;
  message?: string;
}

function unavailable(error: unknown): Failed<"unavailable" | "serverFailed"> {
  if (isServerFailure(error)) {
    // Solo el texto que escribe fogarr: un proxy delante responde otra cosa.
    const text = codeOf(error) === "INTERNAL_SERVER_ERROR" ? errorText(error) : null;
    return { ok: false, reason: "serverFailed", ...(text ? { message: text } : {}) };
  }
  const message = wrongAddressText(error);
  return { ok: false, reason: "unavailable", ...(message ? { message } : {}) };
}

export type SignInResult = { ok: true } | Failed<"invalid" | "twoFactor" | "rateLimited" | "unavailable" | "serverFailed">;

/** `expired`: el reto ha caducado o ha agotado sus intentos; hay que volver a empezar. `retry`: no se ha gastado el código. */
export type SecondFactorResult = { ok: true } | Failed<"invalidCode" | "expired" | "retry" | "rateLimited" | "unavailable" | "serverFailed">;
export type SecondFactorKind = "totp" | "recovery";

/** Con `ok`, el navegador ya va camino del proveedor. `ssoUnavailable`: el proveedor no responde. */
export type SsoStartResult = { ok: true } | Failed<"ssoUnavailable" | "rateLimited" | "unavailable" | "serverFailed">;

/**
 * Inicia sesión: el servidor fija la cookie `HttpOnly`; aquí nunca se ve ni se guarda nada.
 * `twoFactor`: la contraseña es correcta, pero aún no hay sesión; falta `verifySecondFactor`.
 */
export async function signIn(email: string, password: string): Promise<SignInResult> {
  try {
    const { data, error } = await authClient.signIn.email({ email, password });
    if (!error) return (data as { twoFactorRedirect?: unknown } | null)?.twoFactorRedirect === true ? { ok: false, reason: "twoFactor" } : { ok: true };
    if (error.status === 429) return { ok: false, reason: "rateLimited" };
    // 401 (credenciales) y 400 (correo mal formado): el mismo mensaje genérico.
    if (error.status === 401 || error.status === 400) return { ok: false, reason: "invalid" };
    return unavailable(error);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

/** Segundo paso del inicio de sesión: un código de la aplicación de autenticación o uno de recuperación. */
export async function verifySecondFactor(code: string, kind: SecondFactorKind): Promise<SecondFactorResult> {
  const path = kind === "totp" ? "/two-factor/verify-totp" : "/two-factor/verify-backup-code";
  try {
    const { error } = await authClient.$fetch(path, { method: "POST", body: { code: kind === "totp" ? code.replace(/\s/g, "") : code.trim() } });
    if (!error) return { ok: true };
    const errorCode = (error as { code?: unknown }).code;
    if (error.status === 429) return { ok: false, reason: "rateLimited" };
    if (error.status === 409) return { ok: false, reason: "retry" };
    if (error.status === 422 || errorCode === "INVALID_CODE" || errorCode === "INVALID_BACKUP_CODE") return { ok: false, reason: "invalidCode" };
    // Sin reto, caducado o agotado (o el segundo factor se ha desactivado entretanto): desde la contraseña.
    if (error.status === 401 || error.status === 400) return { ok: false, reason: "expired" };
    return unavailable(error);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

const leaveTo = (url: string): void => window.location.assign(url);

async function goToProvider(path: string, body: Record<string, string>, leave: (url: string) => void): Promise<SsoStartResult> {
  try {
    const { data, error } = await authClient.$fetch<{ url?: unknown }>(path, { method: "POST", body });
    if (error?.status === 503) return { ok: false, reason: "ssoUnavailable" };
    if (error?.status === 429) return { ok: false, reason: "rateLimited" };
    if (error) return unavailable(error);
    const url = data?.url;
    if (typeof url !== "string" || !/^https?:\/\//i.test(url) || !URL.canParse(url)) return { ok: false, reason: "unavailable" };
    leave(url);
    return { ok: true };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

/** Entra con SSO: lleva al proveedor y, a la vuelta, a `callbackPath` (ruta interna). */
export function startSso(callbackPath: string, leave = leaveTo): Promise<SsoStartResult> {
  return goToProvider("/sign-in/social", { callbackURL: callbackPath }, leave);
}

/** Vincula la cuenta de la sesión abierta con el proveedor; vuelve a `/account/security`. */
export function startSsoLink(leave = leaveTo): Promise<SsoStartResult> {
  return goToProvider("/link-social", {}, leave);
}

/** Cierra la sesión en el servidor (borra la fila de `core_session`). */
export async function signOut(): Promise<boolean> {
  try {
    const { error } = await authClient.signOut();
    return !error;
  } catch {
    return false;
  }
}
