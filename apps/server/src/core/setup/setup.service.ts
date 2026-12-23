import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "kysely";
import type { SetupRunInput, SetupRunOutput, SetupStatus } from "@fogarr/core/contract";
import {
  defaultEnabledModules,
  DeniedError,
  isModuleAllowed,
  NotFoundError,
  PolicyError,
  RateLimitedError,
  ValidationError,
  type HouseholdType,
  type ModuleId,
} from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { Secret } from "@/core/config";
import { getRootDb } from "@/core/db/root";
import { insertOwnedHousehold, isTimeZone, type ModuleSetup } from "@/core/households";
import { clientKey, consumeRateLimit, SETUP_RULE } from "@/core/rate-limit";
import { insertUserAccount } from "@/core/users";

/** Bloqueo consultivo del asistente: «setup» en ASCII (0x7365747570). Distinto del migrador. */
const SETUP_LOCK_KEY = "495891182960";

export interface SetupOptions extends ModuleSetup {
  hashPassword(password: string): Promise<string>;
  /** Nombre del hogar personal, ya traducido («Personal»). */
  personalHouseholdName: string;
  now: Date;
}

async function hasUsers(): Promise<boolean> {
  const row = await getRootDb().selectFrom("core_user").select("id").limit(1).executeTakeFirst();
  return row !== undefined;
}

/**
 * ¿Falta completar el asistente? Nunca cuántos usuarios hay (RF-NUC-02). Mientras falta, dice
 * también si pide el código de instalación (RF-NUC-03); después, solo `{ required: false }`.
 */
export async function getSetupStatus(setupToken: Secret | null): Promise<SetupStatus> {
  if (await hasUsers()) return { required: false };
  return { required: true, tokenRequired: setupToken !== null };
}

/** Compara en tiempo constante: los sha256 miden lo mismo sea cual sea el código recibido. */
function isSetupToken(expected: Secret, received: string | undefined): boolean {
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(expected.reveal()), digest(received ?? ""));
}

function modulesFor(type: HouseholdType, options: SetupOptions, requested?: readonly ModuleId[]): ModuleId[] {
  const available = options.descriptors.filter(
    (descriptor) => isModuleAllowed(descriptor, type) && !options.disabledModules.includes(descriptor.id),
  );
  if (!requested) {
    const defaults = defaultEnabledModules(options.descriptors, type);
    return available.map((descriptor) => descriptor.id).filter((id) => defaults.includes(id));
  }
  const unique = [...new Set(requested)];
  for (const id of unique) {
    if (!available.some((descriptor) => descriptor.id === id)) {
      throw new ValidationError("Módulo no disponible", { field: "modules", moduleId: id });
    }
  }
  return unique;
}

/**
 * Asistente de instalación (RF-NUC-02): crea, en UNA transacción, el administrador de la
 * instancia con su cuenta de acceso, su hogar `PERSONAL` y su primer hogar `HOME`, cada uno
 * con su miembro `OWNER` y sus módulos.
 *
 * Solo funciona sin usuarios y no se puede repetir, tampoco en carrera:
 *  - con un usuario ya creado responde 404 (`NotFoundError`): la ruta deja de existir;
 *  - dos envíos simultáneos se serializan con un bloqueo consultivo de PostgreSQL tomado
 *    dentro de la transacción; el segundo ve al usuario del primero y recibe 409
 *    `SETUP_ALREADY_DONE`. El índice único del correo no bastaría: dos envíos con correos
 *    distintos crearían dos administradores.
 *
 * No abre la sesión: lo hace quien llama, después de confirmar la transacción.
 */
export async function runSetup(input: SetupRunInput, options: SetupOptions): Promise<SetupRunOutput> {
  if (await hasUsers()) throw new NotFoundError("El asistente ya no está disponible");
  if (!isTimeZone(input.household.timezone)) {
    throw new ValidationError("Zona horaria no válida", { field: "household.timezone" });
  }
  const homeModules = modulesFor("HOME", options, input.modules);
  const personalModules = modulesFor("PERSONAL", options);
  // El hash (lento a propósito) se calcula fuera de la transacción para no retener el bloqueo.
  const passwordHash = await options.hashPassword(input.password);

  const ids = {
    userId: createId(),
    householdId: createId(),
    personalHouseholdId: createId(),
  };
  const { now } = options;
  const { timezone, currency, locale } = input.household;

  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(${SETUP_LOCK_KEY}::bigint)`.execute(trx);
      const existing = await trx.selectFrom("core_user").select("id").limit(1).executeTakeFirst();
      if (existing) throw new PolicyError("SETUP_ALREADY_DONE", "La instalación ya se ha completado");

      await insertUserAccount(trx, {
        userId: ids.userId,
        name: input.name,
        email: input.email,
        locale,
        passwordHash,
        isInstanceAdmin: true,
        now,
      });
      const common = {
        owner: { userId: ids.userId, displayName: input.name },
        actor: { kind: "user", userId: ids.userId, deviceId: null },
        descriptors: options.descriptors,
        disabledModules: options.disabledModules,
        lifecycle: options.lifecycle,
        via: "setup",
        now,
      } as const;
      await insertOwnedHousehold(trx, {
        id: ids.personalHouseholdId,
        name: options.personalHouseholdName,
        type: "PERSONAL",
        timezone,
        currency,
        locale,
        modules: personalModules,
        ...common,
      });
      await insertOwnedHousehold(trx, {
        id: ids.householdId,
        name: input.household.name,
        type: "HOME",
        timezone,
        currency,
        locale,
        modules: homeModules,
        firstSteps: true,
        ...common,
      });
    });
  return ids;
}

export interface SetupAttempt {
  clientIp: string | null;
  /** Código de instalación (`setupCodeOf`, RF-NUC-03), o `null` si el asistente no lo pide. */
  setupToken: Secret | null;
  now: Date;
}

export interface CompleteSetupOptions extends SetupOptions, SetupAttempt {
  /** Abre la sesión del administrador recién creado y devuelve sus cabeceras `Set-Cookie`. */
  signIn(email: string, password: string): Promise<string[]>;
}

/** Puerta común del asistente: 404 si ya hay usuarios, límite de intentos por IP y código. */
async function admitSetupAttempt(received: string | undefined, options: SetupAttempt): Promise<void> {
  // Primero el 404: una instalación ya completada no gasta contadores ni revela nada más.
  if (await hasUsers()) throw new NotFoundError("El asistente ya no está disponible");
  const verdict = await consumeRateLimit(`setup:${clientKey(options.clientIp)}`, SETUP_RULE, options.now);
  if (!verdict.allowed) {
    throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });
  }
  // Después de contar el intento: probar códigos gasta el límite. Sin código o con uno malo, lo mismo.
  if (options.setupToken && !isSetupToken(options.setupToken, received)) {
    throw new DeniedError("SETUP_TOKEN_REQUIRED", "Hace falta el código de instalación");
  }
}

/**
 * `POST /api/v1/setup/code` (RF-NUC-03): comprueba el código en el primer paso, sin crear nada. Gasta
 * el MISMO contador que completar el asistente: no da más intentos para adivinarlo.
 */
export async function checkSetupCode(received: string, options: SetupAttempt): Promise<{ valid: true }> {
  await admitSetupAttempt(received, options);
  return { valid: true };
}

/**
 * Flujo completo de `POST /api/v1/setup`: la puerta común, creación en una transacción y, ya
 * confirmada, apertura de la sesión.
 */
export async function completeSetup(
  input: SetupRunInput,
  options: CompleteSetupOptions,
): Promise<{ output: SetupRunOutput; setCookies: string[] }> {
  await admitSetupAttempt(input.setupToken, options);
  const output = await runSetup(input, options);
  const setCookies = await options.signIn(input.email, input.password);
  return { output, setCookies };
}
