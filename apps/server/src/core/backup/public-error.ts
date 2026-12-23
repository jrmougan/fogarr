import { truncate } from "@fogarr/core/lib/text";

// El motivo de un fallo de copia, para enseñarlo en `/admin`. `pg_dump` y el cliente de PostgreSQL
// escriben en sus errores la dirección, el usuario y la base de datos («connection to server at
// "db" (10.0.0.2), port 5432 failed: FATAL: password authentication failed for user "x"»), y los
// del disco, rutas del servidor. El texto completo queda en el registro.

const MASK = "[oculto]";
const MAX_LENGTH = 300;
/** Nombres del producto: no dicen nada y taparlos estropearía el mensaje. */
const PUBLIC_WORDS = new Set(["fogarr", "postgres", "pg_dump"]);

/** Dirección, usuario, contraseña y base de datos de una cadena de conexión, tal cual y descodificados. */
function connectionValues(databaseUrl: string | undefined): string[] {
  if (!databaseUrl) return [];
  try {
    const url = new URL(databaseUrl);
    const raw = [url.password, url.username, url.hostname.replace(/^\[|\]$/g, ""), url.pathname.slice(1)];
    const decoded = raw.map((value) => {
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    });
    return [...new Set([...raw, ...decoded])].filter((value) => value !== "" && !PUBLIC_WORDS.has(value)).sort((a, b) => b.length - a.length);
  } catch {
    return [];
  }
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * El error de una copia en UNA línea, recortado y sin cadena de conexión, usuario, contraseña,
 * dirección ni rutas. Quita primero los valores de la conexión y después, por su forma, lo que
 * pudiera venir de otro sitio (`PGHOST`, una dirección ya resuelta).
 */
export function publicBackupError(message: string, databaseUrl: string | undefined): string {
  let text = message.replace(/[\s\p{Cc}]+/gu, " ").trim();
  text = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, MASK);
  for (const value of connectionValues(databaseUrl)) {
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(value)}(?![\\p{L}\\p{N}_])`, "gu"), MASK);
  }
  text = text
    // Entre comillas van los datos (servidor, usuario, base de datos, ruta); el nombre de un objeto del esquema sí ayuda.
    .replace(/(\b(?:relation|table|schema|extension|function|column|type)\s+)?"[^"]*"/gi, (match, object: string | undefined) => (object ? match : MASK))
    .replace(/(?<=^|[\s(:])'[^']*'/g, MASK)
    .replace(/\b(password|user|host|hostaddr|dbname)\s*=\s*\S+/gi, `$1=${MASK}`)
    .replace(/\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ECONNRESET)\s+[^\s)]+/g, `$1 ${MASK}`)
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, MASK)
    .replace(/(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi, (match) => (/^\d{2}:\d{2}:\d{2}$/.test(match) ? match : MASK))
    .replace(/(?<![\w.\]])\/[^\s:,;)]+/g, MASK);
  return truncate(text, MAX_LENGTH);
}
