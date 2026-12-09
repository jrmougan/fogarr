import { sql } from "kysely";
import type { SetupRunInput, SetupRunOutput, SetupStatus } from "@fogarr/core/contract";
import {
  defaultEnabledModules,
  isModuleAllowed,
  NotFoundError,
  PolicyError,
  RateLimitedError,
  ValidationError,
  type HouseholdType,
  type ModuleDescriptor,
  type ModuleId,
} from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { getRootDb } from "@/core/db/root";
import { clientKey, consumeRateLimit, SETUP_RULE } from "@/core/rate-limit";

/** Bloqueo consultivo del asistente: «setup» en ASCII (0x7365747570). Distinto del migrador. */
const SETUP_LOCK_KEY = "495891182960";

export interface SetupOptions {
  descriptors: readonly ModuleDescriptor[];
  /** Módulos retirados para toda la instancia (`FOGARR_DISABLED_MODULES`). */
  disabledModules: readonly ModuleId[];
  hashPassword(password: string): Promise<string>;
  /** Nombre del hogar personal, ya traducido («Personal»). */
  personalHouseholdName: string;
  now: Date;
}

async function hasUsers(): Promise<boolean> {
  const row = await getRootDb().selectFrom("core_user").select("id").limit(1).executeTakeFirst();
  return row !== undefined;
}

/** ¿Falta completar el asistente? Solo un booleano: nunca cuántos usuarios hay (RF-NUC-02). */
export async function getSetupStatus(): Promise<SetupStatus> {
  return { required: !(await hasUsers()) };
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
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

      await trx
        .insertInto("core_user")
        .values({ id: ids.userId, name: input.name, email: input.email, locale, isInstanceAdmin: true, createdAt: now, updatedAt: now })
        .execute();
      // Cuenta de acceso con la forma de Better Auth: proveedor `credential`, `accountId` = usuario.
      await trx
        .insertInto("core_account")
        .values({
          id: createId(),
          userId: ids.userId,
          accountId: ids.userId,
          providerId: "credential",
          password: passwordHash,
          createdAt: now,
          updatedAt: now,
        })
        .execute();

      const households: Array<{ id: string; name: string; type: HouseholdType; modules: ModuleId[] }> = [
        { id: ids.personalHouseholdId, name: options.personalHouseholdName, type: "PERSONAL", modules: personalModules },
        { id: ids.householdId, name: input.household.name, type: "HOME", modules: homeModules },
      ];
      for (const household of households) {
        await trx
          .insertInto("core_household")
          .values({
            id: household.id,
            name: household.name,
            type: household.type,
            timezone,
            currency,
            locale,
            createdByUserId: ids.userId,
            createdAt: now,
            updatedAt: now,
          })
          .execute();
        await trx
          .insertInto("core_member")
          .values({
            id: createId(),
            householdId: household.id,
            userId: ids.userId,
            displayName: input.name,
            role: "OWNER",
            joinedAt: now,
            createdAt: now,
            updatedAt: now,
          })
          .execute();
        if (household.modules.length > 0) {
          await trx
            .insertInto("core_household_module")
            .values(household.modules.map((moduleId) => ({ householdId: household.id, moduleId, enabled: true, enabledAt: now })))
            .execute();
        }
      }
    });
  // TODO(core/events): emitir `core.household.created` cuando exista el bus de eventos (RF-NUC-21).
  return ids;
}

export interface CompleteSetupOptions extends SetupOptions {
  clientIp: string | null;
  /** Abre la sesión del administrador recién creado y devuelve sus cabeceras `Set-Cookie`. */
  signIn(email: string, password: string): Promise<string[]>;
}

/**
 * Flujo completo de `POST /api/v1/setup`: 404 si ya hay usuarios, límite de intentos por
 * IP, creación en una transacción y, ya confirmada, apertura de la sesión.
 */
export async function completeSetup(
  input: SetupRunInput,
  options: CompleteSetupOptions,
): Promise<{ output: SetupRunOutput; setCookies: string[] }> {
  // Primero el 404: una instalación ya completada no gasta contadores ni revela nada más.
  if (await hasUsers()) throw new NotFoundError("El asistente ya no está disponible");
  const verdict = await consumeRateLimit(`setup:${clientKey(options.clientIp)}`, SETUP_RULE, options.now);
  if (!verdict.allowed) {
    throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });
  }
  const output = await runSetup(input, options);
  const setCookies = await options.signIn(input.email, input.password);
  return { output, setCookies };
}
