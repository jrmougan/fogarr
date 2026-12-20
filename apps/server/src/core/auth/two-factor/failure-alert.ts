import type { Kysely } from "kysely";
import { createId } from "@fogarr/core/lib/ids";
import { jsonb, tenantDb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { logger } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";

// Aviso al titular por códigos del segundo paso fallidos (RF-NUC-15;
// docs/cambios/2026-12-20-aviso-codigos-fallidos.md). Quien llega a equivocarse aquí ya ha pasado
// el primer paso: si no es el titular, conoce su contraseña.
//
// Los límites y el bloqueo NO dependen de esto, y al revés: cada fallo que se llega a evaluar deja
// una fila en `core_security_event`, que ni un inicio de sesión correcto ni el fin de un bloqueo
// borran. Contar sobre un mes es lo que descubre a quien prueba unos pocos códigos al día.

const DAY_MS = 24 * 60 * 60_000;

/** Única fuente de las cifras: 10 fallos en 30 días, y como mucho un aviso cada 7. */
export const TWO_FACTOR_FAILURE_ALERT = { failures: 10, windowDays: 30, cooldownDays: 7 } as const;
/** Los fallos anotados se borran a los 90 días, como la bandeja: quien los provoca no llena la tabla. */
export const TWO_FACTOR_FAILURE_RETENTION_MS = 90 * DAY_MS;

const FAILED = "twoFactor.codeFailed";
const ALERTED = "twoFactor.failuresAlerted";

export type SecondStepMethod = "totp" | "recoveryCode";

/** ¿Toca avisar? Los fallos anteriores al último aviso ya se contaron y no vuelven a sumar. */
async function isAlertDue(db: Kysely<DB>, userId: string, now: Date): Promise<boolean> {
  const { failures, windowDays, cooldownDays } = TWO_FACTOR_FAILURE_ALERT;
  const windowStart = new Date(now.getTime() - windowDays * DAY_MS);
  const last = await db
    .selectFrom("core_security_event")
    .select("createdAt")
    .where("userId", "=", userId)
    .where("kind", "=", ALERTED)
    .where("createdAt", ">", windowStart)
    .orderBy("createdAt", "desc")
    .limit(1)
    .executeTakeFirst();
  if (last && now.getTime() - last.createdAt.getTime() < cooldownDays * DAY_MS) return false;
  const counted = await db
    .selectFrom("core_security_event")
    .select("id")
    .where("userId", "=", userId)
    .where("kind", "=", FAILED)
    .where("createdAt", ">", last?.createdAt ?? windowStart)
    .limit(failures)
    .execute();
  return counted.length >= failures;
}

async function alertOwner(userId: string, now: Date): Promise<void> {
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      // En fila por cuenta, también entre réplicas: de varios fallos simultáneos solo avisa uno.
      await trx.selectFrom("core_user").select("id").where("id", "=", userId).forNoKeyUpdate().executeTakeFirst();
      if (!(await isAlertDue(trx, userId, now))) return;

      // El aviso es de la CUENTA y la bandeja es de un hogar: va al `PERSONAL`, que tiene toda
      // cuenta y en el que no hay nadie más.
      const personal = await trx
        .selectFrom("core_member as m")
        .innerJoin("core_household as h", "h.id", "m.householdId")
        .select(["m.id as memberId", "m.householdId"])
        .where("m.userId", "=", userId)
        .where("m.status", "=", "ACTIVE")
        .where("h.type", "=", "PERSONAL")
        .executeTakeFirst();
      if (personal) {
        // El correo (RF-NUC-92), cuando exista, es un canal más de `notifyFrom`: aquí no cambia nada.
        await notifyFrom(
          { householdId: personal.householdId, db: tenantDb(trx, personal.householdId), actorMemberId: null, now },
          {
            type: "core.account.twoFactorFailures",
            recipients: [personal.memberId],
            titleKey: "core.notifications.twoFactorFailures.title",
            bodyKey: "core.notifications.twoFactorFailures.body",
            params: { count: TWO_FACTOR_FAILURE_ALERT.failures, days: TWO_FACTOR_FAILURE_ALERT.windowDays },
            ref: { moduleId: "core", entityType: "account", entityId: "security" },
          },
        );
      } else {
        logger.warn({ userId }, "códigos de segundo factor fallidos: la cuenta no tiene hogar personal donde avisar");
      }
      await trx
        .insertInto("core_security_event")
        .values({ id: createId(), userId, kind: ALERTED, detail: jsonb({ notified: personal !== undefined }), createdAt: now })
        .execute();
    });
}

async function recordFailure(userId: string, method: SecondStepMethod): Promise<void> {
  const now = new Date();
  const root = getRootDb();
  await root.insertInto("core_security_event").values({ id: createId(), userId, kind: FAILED, detail: jsonb({ method }), createdAt: now }).execute();
  if (await isAlertDue(root, userId, now)) await alertOwner(userId, now);
}

/** Cola del proceso: lo anotado se atiende de uno en uno. Nunca rechaza. */
let queue: Promise<void> = Promise.resolve();

/**
 * Anota un código fallido y avisa si toca, SIN que la respuesta lo espere: ni su contenido ni lo
 * que tarda dicen si se ha avisado, y un error aquí solo se registra.
 *
 * De uno en uno porque avisar retiene una conexión y `notifyFrom` pide otra: varios a la vez,
 * esperando el bloqueo de la misma cuenta, agotarían el `Pool` y se bloquearían entre sí.
 */
export function reportTwoFactorFailure(userId: string, method: SecondStepMethod): void {
  queue = queue
    .then(() => recordFailure(userId, method))
    .catch((err: unknown) => {
      logger.error({ err, userId }, "no se ha podido anotar o avisar de un código de segundo factor fallido");
    });
}

/** Espera a lo que quede en la cola: la parada del proceso (antes de cerrar la base de datos) y las pruebas. */
export async function settleTwoFactorFailures(): Promise<void> {
  await queue;
}

/** Borra los fallos anotados que ya no cuentan. Lo ejecuta el trabajo `core.maintenance.cleanup`. */
export async function pruneTwoFactorFailures(now: Date): Promise<number> {
  const rows = await getRootDb()
    .deleteFrom("core_security_event")
    .where("kind", "=", FAILED)
    .where("createdAt", "<", new Date(now.getTime() - TWO_FACTOR_FAILURE_RETENTION_MS))
    .returning("id")
    .execute();
  return rows.length;
}
