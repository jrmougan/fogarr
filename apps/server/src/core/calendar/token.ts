import { createHash, randomBytes } from "node:crypto";
import { CALENDAR_FEED_TOKEN_PATTERN, CALENDAR_FEED_TOKEN_PREFIX } from "@fogarr/core/kernel";

// El token de un feed ICS (RF-NUC-105). Es la única credencial de la descarga: sale del
// generador aleatorio del sistema y en la base de datos solo vive su sha256. El texto en claro
// existe únicamente en la respuesta que crea el feed (dentro de su URL).

const TOKEN_BYTES = 32;
/** Lo que se guarda para reconocerlo en la lista: `fgc_` y cuatro caracteres. */
const DISPLAY_PREFIX_LENGTH = 8;

/** sha256 en hexadecimal del token SIN la extensión `.ics`: lo único que se guarda. */
export function hashFeedToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export interface NewFeedToken {
  /** En claro: se entrega UNA vez y no se guarda ni se registra. */
  value: string;
  hash: string;
  prefix: string;
}

/** Token nuevo: `fgc_` + 32 bytes aleatorios en base64url (256 bits, 43 caracteres). */
export function generateFeedToken(): NewFeedToken {
  const value = `${CALENDAR_FEED_TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
  return { value, hash: hashFeedToken(value), prefix: value.slice(0, DISPLAY_PREFIX_LENGTH) };
}

/** Hash con el que buscar el feed de una ruta `fgc_….ics`, o `null` si no tiene su forma. */
export function feedTokenLookup(pathToken: string): string | null {
  if (!CALENDAR_FEED_TOKEN_PATTERN.test(pathToken)) return null;
  return hashFeedToken(pathToken.slice(0, -".ics".length));
}
