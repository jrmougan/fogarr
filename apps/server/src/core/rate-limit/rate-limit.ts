import { sql } from "kysely";
import { getRootDb } from "@/core/db/root";

/** Regla de un límite: como mucho `limit` intentos por ventana deslizante de `windowMs`. */
export interface RateLimitRule {
  limit: number;
  windowMs: number;
  /**
   * Los intentos rechazados no suman más allá de `limit + 1`: insistir no alarga la espera. Es
   * para las claves de una CUENTA, donde quien insiste puede no ser quien se queda fuera.
   */
  capRejected?: boolean;
}

export interface RateLimitVerdict {
  allowed: boolean;
  /** Segundos hasta que tiene sentido reintentar (cabecera `Retry-After`); 0 si se permite. */
  retryAfterSeconds: number;
}

/** Inicio de sesión: 10 intentos por IP en 5 minutos (docs/spec/01-nucleo.md, RF-NUC-11). */
export const SIGN_IN_RULE: RateLimitRule = { limit: 10, windowMs: 5 * 60_000 };
/** Asistente de instalación: mismo tope por IP (RNF-NUC-02). */
export const SETUP_RULE: RateLimitRule = { limit: 10, windowMs: 5 * 60_000 };

/** Canje de invitaciones: 10 por IP en 10 minutos (docs/spec/01-nucleo.md, RF-NUC-48). */
export const INVITE_CLAIM_RULE: RateLimitRule = { limit: 10, windowMs: 10 * 60_000 };
/**
 * Vista previa de una invitación (pública): 30 por IP en 10 minutos. Más holgado que el canje
 * porque la página `/i/{token}` la pide en cada visita; con 256 bits de token, el límite
 * frena el abuso, no una búsqueda por fuerza bruta.
 */
export const INVITE_PREVIEW_RULE: RateLimitRule = { limit: 30, windowMs: 10 * 60_000 };
/** Registro: 10 intentos por IP en 10 minutos (RNF-NUC-02). */
export const REGISTER_RULE: RateLimitRule = { limit: 10, windowMs: 10 * 60_000 };
/**
 * Cambio de contraseña: 5 intentos por USUARIO en 15 minutos (RF-NUC-13). La clave es el
 * usuario y no la IP: quien tiene una sesión robada no gana intentos cambiando de red.
 */
export const PASSWORD_CHANGE_RULE: RateLimitRule = { limit: 5, windowMs: 15 * 60_000 };
/** Confirmar la contraseña antes de una acción delicada de `/admin`: 5 intentos por USUARIO en 15 minutos (RF-NUC-18). Insistir con una sesión robada no alarga la espera de su dueño. */
export const ADMIN_CONFIRMATION_RULE: RateLimitRule = { limit: 5, windowMs: 15 * 60_000, capRejected: true };
/** Escribir la contraseña para borrar la cuenta o un hogar, o cambiar el correo: 5 intentos por USUARIO en 15 minutos, entre todos (RF-NUC-17, RF-NUC-28 y RF-NUC-177). */
export const IDENTITY_CONFIRMATION_RULE: RateLimitRule = { limit: 5, windowMs: 15 * 60_000, capRejected: true };
/** Canje de un enlace de restablecimiento: 10 por IP en 10 minutos (RNF-NUC-02). */
export const PASSWORD_RESET_RULE: RateLimitRule = { limit: 10, windowMs: 10 * 60_000 };
/** «He olvidado la contraseña»: 5 por IP en 15 minutos (RF-NUC-13). */
export const PASSWORD_RESET_REQUEST_RULE: RateLimitRule = { limit: 5, windowMs: 15 * 60_000 };
/** «He olvidado la contraseña»: 3 correos por CUENTA y hora. Al superarlo no se envía nada y la respuesta no cambia. */
export const PASSWORD_RESET_ACCOUNT_RULE: RateLimitRule = { limit: 3, windowMs: 60 * 60_000, capRejected: true };
/** Enlaces para verificar o cambiar el correo: 5 por USUARIO y hora, entre los dos (RF-NUC-176 y RF-NUC-177). */
export const EMAIL_LINK_RULE: RateLimitRule = { limit: 5, windowMs: 60 * 60_000, capRejected: true };
/** Correos sobre el correo de una cuenta a una misma DIRECCIÓN: 3 enlaces y 3 avisos de cada clase por hora, sean de quien sean. Al superarlo no se envía y no se dice. */
export const EMAIL_ADDRESS_RULE: RateLimitRule = { limit: 3, windowMs: 60 * 60_000, capRejected: true };
/** Usar un enlace de correo: 10 por USUARIO en 10 minutos (RF-NUC-176). */
export const EMAIL_CONFIRM_RULE: RateLimitRule = { limit: 10, windowMs: 10 * 60_000, capRejected: true };
/** Invitaciones enviadas por correo: 10 por USUARIO y hora (RF-NUC-49). */
export const INVITE_MAIL_RULE: RateLimitRule = { limit: 10, windowMs: 60 * 60_000 };
/** Correo de prueba desde `/admin/status`: 5 por USUARIO en 10 minutos (RF-NUC-05). */
export const TEST_MAIL_RULE: RateLimitRule = { limit: 5, windowMs: 10 * 60_000 };
/** Avisos de prueba por Telegram, por administrador. */
export const TEST_CHAT_RULE: RateLimitRule = { limit: 10, windowMs: 10 * 60_000 };
/**
 * Enlaces de contraseña que genera un ADMINISTRADOR (cuentas nuevas y restablecimientos): 20 en 10
 * minutos entre los dos (RF-NUC-18). Frena lo que se puede hacer con una sesión robada.
 */
export const ADMIN_PASSWORD_LINK_RULE: RateLimitRule = { limit: 20, windowMs: 10 * 60_000 };
/** Segundo paso del inicio de sesión: 10 códigos por IP en 5 minutos, además de 5 por intento y del bloqueo de la cuenta (RF-NUC-15). */
export const TWO_FACTOR_VERIFY_RULE: RateLimitRule = { limit: 10, windowMs: 5 * 60_000 };
/**
 * Códigos del segundo paso por CUENTA, desde cualquier IP: 15 en 15 minutos, acierten o no. El
 * bloqueo de Better Auth (10 fallos) se mira antes de contarlos y no frena códigos enviados a la
 * vez; este contador sí, porque se reserva de forma atómica antes de comprobar el código.
 */
export const TWO_FACTOR_USER_RULE: RateLimitRule = { limit: 15, windowMs: 15 * 60_000, capRejected: true };
/** Gestionar el segundo factor o desvincular el SSO: 10 por USUARIO en 15 minutos, como con la contraseña. */
export const TWO_FACTOR_MANAGE_RULE: RateLimitRule = { limit: 10, windowMs: 15 * 60_000 };
/** Empezar un inicio de sesión o un vínculo por SSO, y volver del proveedor: 20 de cada por IP en 5 minutos. */
export const SSO_RULE: RateLimitRule = { limit: 20, windowMs: 5 * 60_000 };
/**
 * Subida de adjuntos: 30 por minuto y USUARIO (docs/spec/01-nucleo.md, RF-NUC-70). Acota,
 * además de la cuota del hogar (RF-NUC-77, opcional), lo que puede escribir una cuenta en el disco.
 */
export const ATTACHMENT_UPLOAD_RULE: RateLimitRule = { limit: 30, windowMs: 60_000 };
/** Subidas de los invitados (`GUEST`): 50 al día por HOGAR, entre todos (03-tenancy-y-seguridad.md, apartado 7.7). */
export const ATTACHMENT_GUEST_UPLOAD_RULE: RateLimitRule = { limit: 50, windowMs: 24 * 60 * 60_000 };

/** Crear códigos de emparejamiento: 30 por USUARIO en 10 minutos. */
export const PAIRING_CREATE_RULE: RateLimitRule = { limit: 30, windowMs: 10 * 60_000 };
/** Canje de un código de emparejamiento: 10 por IP en 10 minutos (docs/spec/01-nucleo.md, RF-NUC-153). */
export const PAIRING_REDEEM_RULE: RateLimitRule = { limit: 10, windowMs: 10 * 60_000 };
/**
 * Renovación de credenciales de dispositivo: 30 por IP en 10 minutos (RNF-NUC-02). Una
 * aplicación renueva una vez por hora; el margen es para varias en la misma red.
 */
export const DEVICE_REFRESH_RULE: RateLimitRule = { limit: 30, windowMs: 10 * 60_000 };
/** Avisos push de prueba (`devices.testPush`, RF-NUC-91 e): 5 por USUARIO en 10 minutos. */
export const TEST_PUSH_RULE: RateLimitRule = { limit: 5, windowMs: 10 * 60_000 };
/** Crear claves de API: 10 por USUARIO en 10 minutos (docs/spec/01-nucleo.md, RF-NUC-140). */
export const API_KEY_CREATE_RULE: RateLimitRule = { limit: 10, windowMs: 10 * 60_000 };
/** Pedir la exportación de un hogar: 5 por HOGAR y hora (RF-NUC-134). Cada una recorre todo el hogar y sus ficheros. */
export const HOUSEHOLD_EXPORT_RULE: RateLimitRule = { limit: 5, windowMs: 60 * 60_000 };
/**
 * Peticiones con un `Authorization: Bearer` que NO vale (mal formado, desconocido, caducado
 * o revocado): 20 por IP en 5 minutos; a partir de ahí, 429 en vez de 401. Solo cuentan los
 * fallos: un *token* válido nunca se bloquea por lo que haga otro cliente de la misma red.
 */
export const BEARER_FAILURE_RULE: RateLimitRule = { limit: 20, windowMs: 5 * 60_000 };

/**
 * Peticiones con una clave de API válida, en `/api/v1` y en `/api/mcp` juntas: 120 por minuto
 * y CLAVE (docs/spec/01-nucleo.md, RF-NUC-148).
 */
export const API_KEY_REQUEST_RULE: RateLimitRule = { limit: 120, windowMs: 60_000 };

/**
 * Clave de cliente a partir de su IP. IPv6 se agrupa por /64 (un mismo cliente dispone de
 * todo el prefijo) y una IPv4 incrustada en IPv6 cuenta como esa IPv4. Sin IP conocida
 * (pruebas en memoria) todos comparten la clave `unknown`: falla hacia el lado estricto.
 */
export function clientKey(ip: string | null): string {
  if (!ip) return "unknown";
  const value = ip.trim().toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped?.[1]) return mapped[1];
  if (!value.includes(":")) return value;
  const [head = "", tail = ""] = value.split("%")[0]?.split("::") ?? [];
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = value.includes("::") ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * Veredicto de ventana deslizante a partir de los contadores de la ventana actual y de la
 * anterior: la anterior pesa lo que aún solapa. Función pura.
 */
export function slidingVerdict(
  rule: RateLimitRule,
  counts: { current: number; previous: number },
  now: Date,
): RateLimitVerdict {
  const elapsed = now.getTime() % rule.windowMs;
  const weighted = counts.current + counts.previous * (1 - elapsed / rule.windowMs);
  if (weighted <= rule.limit) return { allowed: true, retryAfterSeconds: 0 };
  // Un milisegundo de margen: justo en el instante, el redondeo puede dejarlo fuera.
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((admittedAt(rule, counts) - elapsed + 1) / 1000)) };
}

/**
 * Milisegundos, desde el inicio de la ventana actual, en que cabrá OTRO intento si no hay más
 * hasta entonces. Puede caer en la ventana siguiente: allí los de esta siguen pesando.
 */
function admittedAt({ limit, windowMs }: RateLimitRule, { current, previous }: { current: number; previous: number }): number {
  const fadesAt = (weight: number, room: number) => windowMs * Math.max(0, 1 - room / weight);
  return current < limit ? fadesAt(previous, limit - current - 1) : windowMs + fadesAt(current, limit - 1);
}

/**
 * Anota un intento y dice si se permite. Los contadores viven en `core_rate_limit`
 * (PostgreSQL), no en memoria: valen con varias réplicas y sobreviven a un reinicio. El
 * incremento es atómico (`INSERT … ON CONFLICT … DO UPDATE`), así que N peticiones
 * simultáneas no pueden pasar todas con una lectura antigua. Los intentos rechazados
 * también cuentan (con `capRejected`, solo hasta `limit + 1`).
 *
 * `key` nunca lleva datos personales en claro más allá de la IP: `<ámbito>:<clientKey(ip)>`.
 */
export async function consumeRateLimit(key: string, rule: RateLimitRule, now: Date): Promise<RateLimitVerdict> {
  const windowStart = new Date(now.getTime() - (now.getTime() % rule.windowMs));
  const previousStart = new Date(windowStart.getTime() - rule.windowMs);
  const root = getRootDb();
  const current = await root
    .insertInto("core_rate_limit")
    .values({ key, windowStart, count: 1 })
    .onConflict((conflict) => conflict.columns(["key", "windowStart"]).doUpdateSet({ count: rule.capRejected ? sql<number>`LEAST("core_rate_limit"."count" + 1, ${rule.limit + 1})` : sql<number>`"core_rate_limit"."count" + 1` }))
    .returning("count")
    .executeTakeFirstOrThrow();
  const previous = await root
    .selectFrom("core_rate_limit")
    .select("count")
    .where("key", "=", key)
    .where("windowStart", "=", previousStart)
    .executeTakeFirst();
  return slidingVerdict(rule, { current: current.count, previous: previous?.count ?? 0 }, now);
}

// Las ventanas antiguas las borra cada hora el trabajo `core.maintenance.cleanup`
// (`@/core/maintenance`; docs/spec/01-nucleo.md, apartado 9.3).
