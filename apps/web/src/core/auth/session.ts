/**
 * Sesión de la web.
 *
 * TODO(core/auth): PENDIENTE. Con Better Auth, `loadSession` consultará la sesión de la
 * cookie (`/api/auth/get-session`) y devolverá `null` si no la hay; la guarda de
 * `routes/_app/route.tsx` redirige entonces a `/login`. Hoy el esqueleto no tiene
 * autenticación: siempre devuelve la sesión de muestra, que solo da acceso al hogar de
 * muestra (`/h/preview`), construido en el navegador sin datos del servidor.
 */
export type Session = { kind: "preview" } | { kind: "user"; userId: string };

export async function loadSession(): Promise<Session | null> {
  return { kind: "preview" };
}
