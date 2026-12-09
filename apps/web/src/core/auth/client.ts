// Cliente de Better Auth: SOLO para iniciar y cerrar sesión (`/api/auth/sign-in/email` y
// `/api/auth/sign-out`, las dos únicas rutas de Better Auth que el servidor expone). Todo
// lo demás, incluida la sesión actual (`GET /api/v1/me`), va por el cliente del contrato.
import { createAuthClient } from "better-auth/react";

const authClient = createAuthClient({ baseURL: window.location.origin, basePath: "/api/auth" });

export type SignInResult = { ok: true } | { ok: false; reason: "invalid" | "rateLimited" | "unavailable" };

/** Inicia sesión: el servidor fija la cookie `HttpOnly`; aquí nunca se ve ni se guarda nada. */
export async function signIn(email: string, password: string): Promise<SignInResult> {
  try {
    const { error } = await authClient.signIn.email({ email, password });
    if (!error) return { ok: true };
    if (error.status === 429) return { ok: false, reason: "rateLimited" };
    // 401 (credenciales) y 400 (correo mal formado): el mismo mensaje genérico.
    if (error.status === 401 || error.status === 400) return { ok: false, reason: "invalid" };
    return { ok: false, reason: "unavailable" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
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
