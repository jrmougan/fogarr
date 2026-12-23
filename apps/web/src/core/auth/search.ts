import { SSO_ERRORS, type SsoError } from "@fogarr/core/contract";
import { safeRedirect } from "./session";

export interface LoginSearch {
  /** Ruta interna a la que volver. */
  redirect?: string;
  /** Vuelta del SSO con el segundo factor activo: la página se abre en el segundo paso. */
  twoFactor?: 1;
  ssoError?: SsoError;
  /** Se acaba de borrar la cuenta (RF-NUC-17): la página lo dice. */
  accountDeleted?: 1;
}

/** `?ssoError=` (RF-NUC-16): un valor fuera de la lista cerrada se trata como el genérico. */
export function ssoErrorSearch(search: Record<string, unknown>): { ssoError?: SsoError } {
  const value = search["ssoError"];
  if (value === undefined) return {};
  return { ssoError: SSO_ERRORS.find((code) => code === value) ?? "failed" };
}

/** Parámetros de `/login`: cualquier otro, o un destino que salga de este origen, se descarta. */
export function loginSearch(search: Record<string, unknown>): LoginSearch {
  const target = safeRedirect(search["redirect"]);
  // El enrutador interpreta `1` como número; escrito entre comillas llega como texto.
  const twoFactor = String(search["twoFactor"]) === "1";
  const accountDeleted = String(search["accountDeleted"]) === "1";
  return { ...(target ? { redirect: target } : {}), ...(twoFactor ? { twoFactor: 1 } : {}), ...(accountDeleted ? { accountDeleted: 1 } : {}), ...ssoErrorSearch(search) };
}
