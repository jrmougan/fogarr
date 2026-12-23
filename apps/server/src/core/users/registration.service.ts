import type { RegisterInput, RegisterOutput } from "@fogarr/core/contract";
import {
  canRegister,
  DeniedError,
  initialModules,
  NotFoundError,
  PolicyError,
  RateLimitedError,
  type RegistrationPolicy,
} from "@fogarr/core/kernel";
import type { Locale } from "@fogarr/core/i18n";
import { createId } from "@fogarr/core/lib/ids";
import { getRootDb } from "@/core/db/root";
import { insertOwnedHousehold, type ModuleSetup } from "@/core/households";
import { admitMember, assertHouseholdHasRoom, assertInviteUsable, openInviteAdmission, resolveInvite } from "@/core/invites";
import { clientKey, consumeRateLimit, REGISTER_RULE } from "@/core/rate-limit";
import { insertUserAccount } from "./accounts";

export interface RegisterOptions extends ModuleSetup {
  /** `FOGARR_REGISTRATION` (RF-NUC-10). */
  policy: RegistrationPolicy;
  hashPassword(password: string): Promise<string>;
  /** Nombre del hogar personal, ya traducido («Personal»). */
  personalHouseholdName: string;
  /** Valores por defecto de la instancia para el hogar personal. */
  defaults: { timezone: string; currency: string; locale: Locale };
  /** Tope de miembros activos por hogar de la instancia (`FOGARR_MAX_MEMBERS`). */
  maxMembers: number;
  clientIp: string | null;
  now: Date;
}

/** Código de PostgreSQL de una violación de índice único. */
const UNIQUE_VIOLATION = "23505";

const inviteRequired = () => new DeniedError("INVITE_REQUIRED", "Hace falta una invitación válida");

/**
 * Registro de una cuenta nueva (RF-NUC-10), por el MISMO camino que el asistente: usuario,
 * cuenta de acceso, hogar `PERSONAL` y su miembro `OWNER` en una transacción.
 *
 *  - `closed`: 403 `REGISTRATION_CLOSED`, sin gastar contadores.
 *  - Con token de invitación (`invite` u `open`): la cuenta nace YA unida al hogar que
 *    invita, en la misma transacción y con los mismos pasos que el canje (RF-NUC-48): hogar
 *    bloqueado, enlace revalidado dentro, tope de miembros, uso consumido con el `UPDATE`
 *    condicional y rol exacto. Un enlace de un uso crea, como mucho, una cuenta. Si el
 *    enlace no sirve (403 `INVITE_REQUIRED`, sea cual sea el motivo) o el hogar está lleno
 *    (409 `HOUSEHOLD_FULL`), no se crea nada.
 *  - Sin token: solo con `open`, y crea solo la cuenta; con `invite`, 403 `INVITE_REQUIRED`.
 *
 * No permite averiguar si un correo ya tiene cuenta. El enlace y el tope se comprueban ANTES
 * de mirar el correo, así que los errores no dependen de él; con un correo existente no se
 * crea nada, no se consume ningún uso y la respuesta es idéntica a la de un alta. El hash de
 * la contraseña (lo lento) se calcula siempre, antes de la transacción. Tampoco abre sesión:
 * quien se registra la inicia después con su contraseña, y ahí una cuenta ajena no entra.
 * Quien ya tiene cuenta se une iniciando sesión y canjeando el enlace.
 */
export async function register(input: RegisterInput, options: RegisterOptions): Promise<RegisterOutput> {
  if (options.policy === "closed") throw new DeniedError("REGISTRATION_CLOSED", "El registro está cerrado");
  const verdict = await consumeRateLimit(`register:${clientKey(options.clientIp)}`, REGISTER_RULE, options.now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });

  const { now, defaults } = options;
  const token = input.inviteToken;
  // Descarte barato, antes del hash: la comprobación que cuenta es la de dentro de la transacción.
  const preliminary = token === undefined ? null : await resolveInvite(token, now);
  if (token === undefined ? !canRegister(options.policy, false) : preliminary?.status !== "valid") throw inviteRequired();

  const passwordHash = await options.hashPassword(input.password);
  const userId = createId();
  const locale = input.locale ?? defaults.locale;
  try {
    await getRootDb()
      .transaction()
      .execute(async (trx) => {
        // El hogar que invita se bloquea ANTES de tocar `core_user`: todas las uniones a ese
        // hogar van en fila, y dos registros con el mismo correo y el mismo enlace, también.
        const admission = token === undefined ? null : await openInviteAdmission(trx, token, { now, maxMembers: options.maxMembers });
        if (token !== undefined && !admission) throw inviteRequired();
        if (admission) {
          assertInviteUsable(admission);
          await assertHouseholdHasRoom(admission);
        }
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
          actor: { kind: "user", userId, deviceId: null },
          descriptors: options.descriptors,
          disabledModules: options.disabledModules,
          lifecycle: options.lifecycle,
          now,
        });
        // Si el uso ya no se puede consumir, la transacción entera se deshace: no hay cuenta.
        if (admission) await admitMember(admission, { userId, displayName: input.name });
      });
  } catch (error) {
    // Un enlace que no sirve responde siempre lo mismo, sin decir por qué.
    if (error instanceof NotFoundError || (error instanceof PolicyError && (error.code.startsWith("INVITE_") || error.code === "MEMBER_ALREADY_CLAIMED"))) throw inviteRequired();
    // Dos registros simultáneos con el mismo correo (sin compartir hogar): el segundo choca
    // con el índice único, se deshace entero y recibe la respuesta de un correo existente.
    if ((error as { code?: unknown } | null)?.code !== UNIQUE_VIOLATION) throw error;
  }
  return { accepted: true };
}
