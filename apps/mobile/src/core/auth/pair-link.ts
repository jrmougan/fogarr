// Enlaces del emparejamiento (RF-NUC-153 y RF-NUC-154). Puro.
//
// - Ida del flujo A: `{servidor}/pair?challenge=…&state=…&device=…&platform=…&method=S256`.
// - Vuelta del flujo A: `fogarr://pair?code=…&state=…` (destino fijo en la web).
// - Flujo B: `fogarr://pair?server=…&code=…` (contenido del QR de `/account/devices`).
//
// El análisis es ESTRICTO: solo `fogarr://pair?`, sin parámetros repetidos ni desconocidos,
// y cada forma con sus dos parámetros exactos. Una vuelta del flujo A que trajera `server`
// se rechaza: durante el flujo A el servidor es el que escribió el usuario, nunca el enlace.
import { PAIR_RETURN_TARGET, PKCE_METHOD, type DevicePlatform } from "@fogarr/core/kernel";
import { pairLinkSchema, pairReturnSchema } from "@fogarr/core/contract";
import { normalizeServerUrl } from "./server-url";

export type PairLink =
  /** Vuelta del flujo A: solo sirve si hay un emparejamiento en curso con ese `state`. */
  | { kind: "return"; code: string; state: string }
  /** QR del flujo B: hay que enseñar el servidor y pedir confirmación antes de usarlo. */
  | { kind: "qr"; server: string; code: string; insecureLocal: boolean };

/** Longitud máxima que se acepta de un enlace (un QR legítimo ronda los 100 caracteres). */
const MAX_LINK_LENGTH = 2048;

/** Parámetros de una consulta, o `null` si alguno está repetido o mal codificado. */
function parseQuery(query: string): Map<string, string> | null {
  const params = new Map<string, string>();
  if (query.length === 0) return params;
  for (const part of query.split("&")) {
    const equals = part.indexOf("=");
    if (equals <= 0) return null;
    let key: string;
    let value: string;
    try {
      key = decodeURIComponent(part.slice(0, equals));
      value = decodeURIComponent(part.slice(equals + 1).replace(/\+/g, " "));
    } catch {
      return null;
    }
    if (params.has(key)) return null;
    params.set(key, value);
  }
  return params;
}

function hasExactly(params: Map<string, string>, keys: readonly string[]): boolean {
  return params.size === keys.length && keys.every((key) => params.has(key));
}

/**
 * Analiza un enlace `fogarr://pair?…` (de un QR escaneado o de un enlace que abre el
 * sistema). Devuelve `null` si no es un enlace de emparejamiento válido: el llamador lo
 * ignora sin más.
 */
export function parsePairLink(link: string): PairLink | null {
  const text = link.trim();
  if (text.length > MAX_LINK_LENGTH) return null;
  const prefix = `${PAIR_RETURN_TARGET}?`;
  if (!text.startsWith(prefix) || text.includes("#")) return null;
  const params = parseQuery(text.slice(prefix.length));
  if (!params) return null;

  if (hasExactly(params, ["code", "state"])) {
    const parsed = pairReturnSchema.safeParse({ code: params.get("code"), state: params.get("state") });
    return parsed.success ? { kind: "return", code: parsed.data.code, state: parsed.data.state } : null;
  }
  if (hasExactly(params, ["server", "code"])) {
    const parsed = pairLinkSchema.safeParse({ server: params.get("server"), code: params.get("code") });
    if (!parsed.success) return null;
    // La dirección del QR pasa por la MISMA validación que una escrita a mano: HTTPS
    // obligatorio salvo hacia redes locales, sin credenciales en la URL.
    const server = normalizeServerUrl(parsed.data.server);
    if (!server.ok || !/^https?:\/\//i.test(parsed.data.server)) return null;
    return { kind: "qr", server: server.url, code: parsed.data.code, insecureLocal: server.insecureLocal };
  }
  return null;
}

/** ¿Es un enlace de emparejamiento (aunque no sea válido)? Para que nadie más lo enrute. */
export function isPairLink(link: string): boolean {
  const text = link.trim();
  return text === PAIR_RETURN_TARGET || text.startsWith(`${PAIR_RETURN_TARGET}?`) || text.startsWith(`${PAIR_RETURN_TARGET}/`);
}

/** Lo que la página `/pair` necesita para pedir la aprobación (RF-NUC-153). */
export interface PairPageRequest {
  challenge: string;
  state: string;
  deviceName: string;
  platform: DevicePlatform;
}

/** `{servidor}/pair?challenge=…&state=…&device=…&platform=…&method=S256`. Sin el verificador. */
export function buildPairPageUrl(serverUrl: string, request: PairPageRequest): string {
  const query = [
    ["challenge", request.challenge],
    ["state", request.state],
    ["device", request.deviceName],
    ["platform", request.platform.toLowerCase()],
    ["method", PKCE_METHOD],
  ]
    .map(([key, value]) => `${key}=${encodeURIComponent(value as string)}`)
    .join("&");
  return `${serverUrl.replace(/\/+$/, "")}/pair?${query}`;
}
