import type { RegisterInput, RegisterOutput } from "@fogarr/core/contract";
import {
  canRegister,
  DeniedError,
  initialModules,
  RateLimitedError,
  type ModuleDescriptor,
  type ModuleId,
  type RegistrationPolicy,
} from "@fogarr/core/kernel";
import type { Locale } from "@fogarr/core/i18n";
import { createId } from "@fogarr/core/lib/ids";
import { getRootDb } from "@/core/db/root";
import { resolveInvite } from "@/core/invites";
import { clientKey, consumeRateLimit, REGISTER_RULE } from "@/core/rate-limit";
import { insertOwnedHousehold, insertUserAccount } from "./accounts";

export interface RegisterOptions {
  /** `FOGARR_REGISTRATION` (RF-NUC-10). */
  policy: RegistrationPolicy;
  descriptors: readonly ModuleDescriptor[];
  disabledModules: readonly ModuleId[];
  hashPassword(password: string): Promise<string>;
  /** Nombre del hogar personal, ya traducido («Personal»). */
  personalHouseholdName: string;
  /** Valores por defecto de la instancia para el hogar personal. */
  defaults: { timezone: string; currency: string; locale: Locale };
  clientIp: string | null;
  now: Date;
}

/** Código de PostgreSQL de una violación de índice único. */
const UNIQUE_VIOLATION = "23505";

/**
 * Registro de una cuenta nueva (RF-NUC-10), por el MISMO camino que el asistente: usuario,
 * cuenta de acceso, hogar `PERSONAL` y su miembro `OWNER` en una transacción.
 *
 *  - `closed`: 403 `REGISTRATION_CLOSED`, sin gastar contadores.
 *  - `invite` (por defecto): hace falta una invitación `MEMBER` que sirva AHORA; si no, 403
 *    `INVITE_REQUIRED`, sea cual sea el motivo. La invitación NO se consume aquí: la unión
 *    al hogar se confirma después, con la sesión abierta, en `/i/{token}` (RF-NUC-47).
 *  - `open`: no hace falta invitación.
 *
 * No permite averiguar si un correo ya tiene cuenta: con un correo existente no cambia nada
 * y la respuesta es idéntica a la de un alta. El hash de la contraseña (lo lento) se calcula
 * siempre, antes de mirar el correo. Tampoco abre sesión: quien se registra la inicia
 * después con su contraseña, y ahí una cuenta ajena simplemente no entra.
 */
export async function register(input: RegisterInput, options: RegisterOptions): Promise<RegisterOutput> {
  if (options.policy === "closed") throw new DeniedError("REGISTRATION_CLOSED", "El registro está cerrado");
  const verdict = await consumeRateLimit(`register:${clientKey(options.clientIp)}`, REGISTER_RULE, options.now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });

  const invite = input.inviteToken === undefined ? null : await resolveInvite(input.inviteToken, options.now);
  if (!canRegister(options.policy, invite?.status === "valid")) {
    throw new DeniedError("INVITE_REQUIRED", "Hace falta una invitación válida");
  }

  const passwordHash = await options.hashPassword(input.password);
  const { now, defaults } = options;
  const userId = createId();
  const locale = input.locale ?? defaults.locale;
  try {
    await getRootDb()
      .transaction()
      .execute(async (trx) => {
        const existing = await trx.selectFrom("core_user").select("id").where("email", "=", input.email).executeTakeFirst();
        if (existing) return;
        await insertUserAccount(trx, { userId, name: input.name, email: input.email, locale, passwordHash, isInstanceAdmin: false, now });
        await insertOwnedHousehold(trx, {
          id: createId(),
          name: options.personalHouseholdName,
          type: "PERSONAL",
          timezone: defaults.timezone,
          currency: defaults.currency,
          locale,
          modules: initialModules(options.descriptors, "PERSONAL", options.disabledModules),
          owner: { userId, displayName: input.name },
          now,
        });
      });
  } catch (error) {
    // Dos registros simultáneos con el mismo correo: el segundo choca con el índice único y
    // recibe la misma respuesta que si el correo ya existiera.
    if ((error as { code?: unknown } | null)?.code !== UNIQUE_VIOLATION) throw error;
  }
  return { accepted: true };
}
