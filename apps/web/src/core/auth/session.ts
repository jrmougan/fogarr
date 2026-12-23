import type { QueryClient } from "@tanstack/react-query";
import type { Me, SetupStatus } from "@fogarr/core/contract";
import { errorStatus, isServerFailure, SESSION_PROBE, type ApiQueryUtils } from "@/core/api";

/** Lo que estas funciones necesitan del contexto del enrutador. */
export interface SessionContext {
  queryClient: QueryClient;
  api: ApiQueryUtils;
}

/** Sesión de la web: el usuario de la cookie y sus hogares (`GET /api/v1/me`). */
export type Session = Me;

/**
 * Sesión actual, o `null` si no hay (la API responde 401). La cookie es `HttpOnly`: la web
 * no puede leerla, así que la única forma de saber si hay sesión es preguntar a la API.
 * Cualquier otro fallo (sin red, 5xx) se propaga: no es «sin sesión».
 */
export async function loadSession(context: SessionContext): Promise<Session | null> {
  try {
    return await context.queryClient.fetchQuery({
      ...context.api.core.me.get.queryOptions({ input: {}, staleTime: 60_000 }),
      meta: { [SESSION_PROBE]: true },
    });
  } catch (error) {
    if (errorStatus(error) === 401) return null;
    throw error;
  }
}

/**
 * ¿Falta completar el asistente de instalación? (RF-NUC-02). Una instalación completada no
 * vuelve atrás: la respuesta `false` se recuerda mientras dure la página. `tokenRequired`: el
 * asistente pide además el código de instalación (RF-NUC-03).
 */
export async function loadSetupStatus(context: SessionContext): Promise<SetupStatus> {
  const options = context.api.core.setup.status.queryOptions({ input: {} });
  const cached = context.queryClient.getQueryData(options.queryKey);
  if (cached && !cached.required) return cached;
  return context.queryClient.fetchQuery({ ...options, staleTime: 0 });
}

/** Tras completar el asistente: ya no hace falta, y hay una sesión nueva que leer. */
export function markSetupDone(context: SessionContext): void {
  context.queryClient.setQueryData(context.api.core.setup.status.queryOptions({ input: {} }).queryKey, { required: false });
  resetSession(context);
}

/**
 * Tras un inicio de sesión correcto: olvida lo leído antes y comprueba que la cookie ha
 * quedado guardada preguntando por la sesión (`GET /api/v1/me`).
 *  - `ok`: hay sesión;
 *  - `sessionNotKept`: el servidor aceptó los datos, pero la siguiente petición llega sin
 *    sesión (401). Pasa cuando el navegador descarta la cookie `Secure` por `http://`, p. ej.
 *    Safari o el simulador de iOS con `http://localhost` sin `FOGARR_INSECURE_COOKIES=true`;
 *    sin esta comprobación, la web volvía a `/login` y se quedaba en «Entrando…»;
 *  - `unavailable`: no se ha podido preguntar (sin red); `serverFailed`: el servidor ha fallado (5xx).
 */
export async function confirmSession(context: SessionContext): Promise<"ok" | "sessionNotKept" | "unavailable" | "serverFailed"> {
  resetSession(context);
  try {
    return (await loadSession(context)) ? "ok" : "sessionNotKept";
  } catch (error) {
    return isServerFailure(error) ? "serverFailed" : "unavailable";
  }
}

/** Olvida todo lo leído con la sesión anterior (al entrar, al salir y ante un 401). */
export function resetSession(context: SessionContext): void {
  const setupKey = context.api.core.setup.status.queryOptions({ input: {} }).queryKey;
  const setup = context.queryClient.getQueryData(setupKey);
  context.queryClient.clear();
  if (setup) context.queryClient.setQueryData(setupKey, setup);
}

/**
 * Hogar al que lleva `/` (RF-NUC-23): el último abierto en este navegador si el usuario
 * sigue siendo miembro activo; si no, el `HOME` más antiguo; si no tiene, el personal.
 * `lastId` es una preferencia local: manipularla no da acceso a nada.
 */
export function defaultHouseholdId(session: Session, lastId: string | null = null): string | null {
  if (lastId && session.households.some((household) => household.id === lastId)) return lastId;
  const active = session.households.filter((household) => household.status === "ACTIVE");
  return (active.find((household) => household.type === "HOME") ?? active[0] ?? session.households[0])?.id ?? null;
}

/**
 * Destino tras iniciar sesión, tomado de `?redirect=`. Solo rutas internas: un valor que
 * pueda salir de este origen (`//otra.web`, `https://…`, `/\otra.web`) se descarta.
 */
export function safeRedirect(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  // Caracteres de control (tabuladores, saltos de línea): los navegadores los quitan al resolver la URL.
  if ([...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)) return null;
  try {
    const url = new URL(value, "https://fogarr.invalid");
    if (url.origin !== "https://fogarr.invalid") return null;
    if (url.pathname === "/login" || url.pathname === "/setup") return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}
