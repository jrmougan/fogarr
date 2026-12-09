import { createHash } from "node:crypto";
import { ConflictError, ValidationError } from "@fogarr/core/kernel";
import { jsonb } from "@/core/db";
import type { TenantDb } from "@/core/db";

/**
 * Idempotencia de las escrituras `offline: true` (docs/spec/01-nucleo.md, RF-NUC-160;
 * docs/arquitectura/05-clientes-y-api.md, apartado 6.4). La aplica la cadena de guardas de
 * `@/core/http` a partir de los metadatos del contrato: ningún servicio la reimplementa.
 *
 * Con la cabecera `Idempotency-Key`, un procedimiento `offline: true`:
 *
 *  1. RESERVA la clave (`core_idempotency_key`, una fila por hogar, clave y procedimiento)
 *     antes de ejecutar nada: de N peticiones simultáneas con la misma clave, una sola
 *     ejecuta el manejador; las demás esperan su respuesta.
 *  2. Si el manejador termina bien, guarda la respuesta (estado y cuerpo JSON) y la sirve
 *     tal cual a cada reenvío durante 30 días, sin volver a ejecutar.
 *  3. Si el manejador falla (cualquier error, 4xx o 5xx), NO guarda nada y suelta la
 *     reserva: el reintento vuelve a ejecutar. Un error no se «recuerda».
 *
 * La clave es de quien la usó y de su petición: con otro actor o con otra entrada responde
 * 409 `CONFLICT` (`reason: "idempotency-key-reused"`), nunca la respuesta guardada.
 *
 * Límite conocido: la respuesta se guarda DESPUÉS de la transacción del servicio, no dentro.
 * Si el proceso muere entre las dos, la reserva caduca (`IDEMPOTENCY_LEASE_MS`) y el
 * reintento ejecuta otra vez. Por eso un procedimiento `offline: true` debe ser además una
 * operación de intención (apartado 6.4, reglas 1 y 3).
 */

export const IDEMPOTENCY_HEADER = "idempotency-key";
/** Cabecera de respuesta que distingue un reenvío servido de la respuesta guardada. */
export const IDEMPOTENT_REPLAYED_HEADER = "idempotent-replayed";
/** Texto imprimible sin espacios, de 1 a 128 caracteres. */
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{1,128}$/;

/** Cuánto vale la reserva de una petición en curso; pasada, otra petición puede tomarla. */
export const IDEMPOTENCY_LEASE_MS = 60_000;
/** Cuánto espera un reenvío a que termine la petición en curso antes de responder 409. */
export const IDEMPOTENCY_WAIT_MS = 10_000;
const POLL_MS = 100;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Valor de `Idempotency-Key`, o `null` si la petición no la trae. Mal formada: 422. */
export function readIdempotencyKey(headers: Headers): string | null {
  const key = headers.get(IDEMPOTENCY_HEADER);
  if (key === null) return null;
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) throw new ValidationError("Idempotency-Key no válida", { field: "Idempotency-Key" });
  return key;
}

/** Forma canónica de un valor de entrada: claves ordenadas y los ficheros por su contenido. */
async function canonical(value: unknown): Promise<unknown> {
  if (value instanceof Blob) {
    const sha256 = createHash("sha256").update(new Uint8Array(await value.arrayBuffer())).digest("hex");
    return { $blob: { size: value.size, sha256 } };
  }
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return Promise.all(value.map((item) => canonical(item)));
  if (typeof value === "object" && value !== null) {
    const entries: Array<[string, unknown]> = [];
    for (const key of Object.keys(value).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) entries.push([key, await canonical(item)]);
    }
    return entries;
  }
  return typeof value === "bigint" ? { $bigint: value.toString() } : value;
}

/**
 * Huella de una petición: sha256 del procedimiento y de su entrada (parámetros de ruta, de
 * consulta y cuerpo; un fichero cuenta por su tamaño y su sha256, no por su nombre). Solo
 * se guarda la huella: la entrada no se conserva.
 */
export async function requestFingerprint(route: string, input: unknown): Promise<string> {
  return createHash("sha256").update(JSON.stringify([route, await canonical(input)])).digest("hex");
}

function containsBlob(value: unknown): boolean {
  if (value instanceof Blob) return true;
  if (Array.isArray(value)) return value.some(containsBlob);
  if (typeof value === "object" && value !== null && !(value instanceof Date)) return Object.values(value).some(containsBlob);
  return false;
}

export interface IdempotentCall {
  /** Cliente acotado al hogar: la clave nunca sale de él. */
  db: TenantDb;
  /** Usuario que hace la petición. Un actor sin cuenta no puede usar claves de idempotencia. */
  actorUserId: string;
  /** Nombre del procedimiento del contrato: `core.attachments.upload`. */
  route: string;
  key: string;
  fingerprint: string;
  /** Estado HTTP de la respuesta correcta del procedimiento (`successStatus`). */
  successStatus: number;
  now(): Date;
  /** Solo para pruebas: espera entre consultas mientras otra petición está en curso. */
  pause?: (ms: number) => Promise<void>;
}

export interface IdempotentResult {
  /** `true` si la salida es la respuesta guardada y el manejador NO se ha ejecutado. */
  replayed: boolean;
  output: unknown;
}

const reused = () => new ConflictError("Idempotency-Key ya usada con otra petición", { reason: "idempotency-key-reused" });

/**
 * Ejecuta `execute` como mucho una vez por (hogar, clave, procedimiento) y devuelve su
 * salida; en un reenvío, la guardada. Ver la cabecera de este fichero.
 */
export async function runIdempotent(call: IdempotentCall, execute: () => Promise<unknown>): Promise<IdempotentResult> {
  const { db, key, route } = call;
  const pause = call.pause ?? sleep;
  const own = () => db.selectFrom("core_idempotency_key").where("key", "=", key).where("route", "=", route);
  let lease: Date | null = null;

  for (let waited = 0; lease === null; waited += POLL_MS) {
    const now = call.now();
    const until = new Date(now.getTime() + IDEMPOTENCY_LEASE_MS);
    // 1. Reserva: la clave primaria deja pasar a una sola de las peticiones simultáneas.
    const claimed = await db
      .insertInto("core_idempotency_key")
      .values({ key, route, actorUserId: call.actorUserId, requestHash: call.fingerprint, lockedUntil: until, createdAt: now })
      .onConflict((conflict) => conflict.columns(["householdId", "key", "route"]).doNothing())
      .returning("key")
      .executeTakeFirst();
    if (claimed) {
      lease = until;
      break;
    }

    const row = await own().select(["actorUserId", "requestHash", "responseStatus", "responseBody", "lockedUntil"]).executeTakeFirst();
    if (!row) continue; // la petición en curso ha fallado y ha soltado la clave: se vuelve a intentar la reserva
    // 2. La clave es de quien la usó y de su petición: a nadie más se le sirve la respuesta.
    if (row.actorUserId !== call.actorUserId) throw reused();
    if (row.requestHash !== null && row.requestHash !== call.fingerprint) throw reused();
    if (row.responseStatus !== null) return { replayed: true, output: row.responseBody ?? undefined };

    // 3. Otra petición con la misma clave está en curso.
    const lockedUntil = row.lockedUntil;
    if (lockedUntil !== null && lockedUntil.getTime() <= now.getTime()) {
      // Su reserva ha caducado (el proceso murió a medias): la toma una sola petición.
      const taken = await db
        .updateTable("core_idempotency_key")
        .set({ lockedUntil: until })
        .where("key", "=", key)
        .where("route", "=", route)
        .where("responseStatus", "is", null)
        .where("lockedUntil", "=", lockedUntil)
        .returning("key")
        .executeTakeFirst();
      if (taken) lease = until;
      continue;
    }
    if (waited >= IDEMPOTENCY_WAIT_MS) {
      const retryAfterSeconds = Math.max(1, Math.ceil(((lockedUntil?.getTime() ?? now.getTime()) - now.getTime()) / 1000));
      throw new ConflictError("Hay una petición en curso con esa Idempotency-Key", { reason: "idempotency-in-progress", retryAfterSeconds });
    }
    await pause(POLL_MS);
  }

  const mine = () => db.updateTable("core_idempotency_key").where("key", "=", key).where("route", "=", route).where("responseStatus", "is", null).where("lockedUntil", "=", lease);
  const release = () => db.deleteFrom("core_idempotency_key").where("key", "=", key).where("route", "=", route).where("responseStatus", "is", null).where("lockedUntil", "=", lease).execute();

  let output: unknown;
  try {
    output = await execute();
  } catch (error) {
    // Un error no se recuerda: el reintento ejecuta de nuevo.
    await release().catch(() => undefined);
    throw error;
  }
  if (containsBlob(output)) {
    // Una respuesta binaria no se puede guardar: ese procedimiento no debería ser `offline`.
    await release().catch(() => undefined);
    return { replayed: false, output };
  }
  // Se guarda lo que el cliente ha recibido: la salida ya validada, como JSON.
  const body = output === undefined ? null : jsonb(output);
  await mine().set({ responseStatus: call.successStatus, responseBody: body, lockedUntil: null }).execute();
  return { replayed: false, output };
}
