import { sql, type Kysely, type Transaction } from "kysely";
import type { AccountRemovalCheck, AccountRemoveInput } from "@fogarr/core/contract";
import { ConflictError, NotFoundError, PolicyError } from "@fogarr/core/kernel";
import { assertAnotherAdmin, hasAnotherAdmin } from "@/core/admin";
import { tenantDb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { deleteHousehold, requestFilePurge } from "@/core/household-removal";
import { applyDeparture } from "@/core/households";
import { confirmIdentity, identityMethod, requireWebActor, type ConfirmedIdentity, type IdentityCall } from "@/core/identity";
import { isActiveInstanceAdmin, lockInstanceAdmins } from "@/core/instance";
import { revokeUserInvites } from "@/core/invites";
import { logger } from "@/core/kernel";
import { deletePendingChallenges } from "@/core/users";

// Borrar MI cuenta (docs/spec/01-nucleo.md, RF-NUC-17). No se deshace.
//
// Orden de bloqueo: administradores → hogares, por `id` → segundo factor → cuenta → el resto. Todo lo que
// da una pertenencia bloquea antes su hogar, y todo lo que cuelga de la cuenta la referencia: con esas
// filas tomadas, nada suyo puede aparecer.
//
// Lo que apunta a la persona, columna a columna:
//  - Con clave foránea y cascada a `core_user`: sesiones, contraseña y SSO, segundo factor, dispositivos
//    (con su historial y sus envíos push), códigos de emparejamiento, claves de API, historial de
//    seguridad, preferencias de avisos y enlaces y avisos de correo pendientes (`core_account_email`, con
//    sus direcciones). Caen con la cuenta: una sesión que se abriera entretanto, también.
//  - `core_member.userId`: a NULL en TODOS sus hogares, también en los que ya había dejado.
//  - `core_household.createdByUserId`: a NULL. Quién creó el hogar sigue en la actividad, por su ficha.
//  - `core_household.removalRequestedByUserId`: a NULL. El hogar se borra igual cuando venza su plazo.
//  - `core_idempotency_key.actorUserId`: se borran las filas; solo ella podía recibir esas respuestas.
//  - `core_verification.value`: enlaces de contraseña y segundos pasos a medias; se borran.
//  - `core_rate_limit.key` («<límite>:<userId>»): se borran.
//  - `core_security_event.detail.byUserId` en filas de OTRAS cuentas (lo que administró): a `null`.
//    Quien lo sufrió sigue viendo que lo hizo un administrador.
//  - Sus avisos en hogares compartidos: se borran; eran su bandeja y nadie más la lee.
//  - Sus exportaciones de otros hogares llevan SUS listas privadas y nadie más puede bajarlas: caducan ya
//    (la limpieza horaria borra el fichero) y las que están en marcha se anulan.
//  - El avatar con imagen es un adjunto de su hogar personal y se va con él.
//  - Sus listas privadas en hogares compartidos se quedan archivadas y sin que nadie las vea, como en
//    cualquier baja (03-listas.md, 9.2): lo hace Listas al recibir `core.member.left`.

/** Espera máxima por un bloqueo. Por debajo de `deadlock_timeout` (1 s): si hay cruce, cede ESTA transacción. */
const LOCK_TIMEOUT = "300ms";
const MAX_ATTEMPTS = 15;
/** Interbloqueo y plazo de bloqueo agotado. */
const RETRYABLE = new Set(["40P01", "55P03"]);

/** Algo ha cambiado entre mirar y bloquear: se empieza otra vez. */
class ChangedMeanwhile extends Error {}

interface Membership {
  memberId: string;
  householdId: string;
  householdName: string;
  isPersonal: boolean;
  isActive: boolean;
  isOwner: boolean;
  /** Cuándo se borrará, si está a la espera (RF-NUC-28). */
  removalDueAt: Date | null;
}

/**
 * Uno propio a la espera de borrarse no impide borrar la cuenta: ya tiene fecha, y se borrará en ella
 * aunque no quede quien pueda recuperarlo.
 */
const open = (memberships: readonly Membership[]) => memberships.filter((item) => item.removalDueAt === null);

async function membershipsOf(db: Kysely<DB>, userId: string): Promise<Membership[]> {
  const rows = await db
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .select(["m.id as memberId", "m.householdId", "m.role", "m.status", "h.name", "h.type", "h.removalDueAt"])
    .where("m.userId", "=", userId)
    .orderBy("h.createdAt")
    .orderBy("h.id")
    .execute();
  return rows.map((row) => ({
    memberId: row.memberId,
    householdId: row.householdId,
    householdName: row.name,
    // El suyo: solo eso se borra entero.
    isPersonal: row.type === "PERSONAL" && row.role === "OWNER",
    isActive: row.status === "ACTIVE",
    isOwner: row.status === "ACTIVE" && row.role === "OWNER",
    removalDueAt: row.removalDueAt,
  }));
}

/**
 * Hogares que se quedarían sin propietario: soy el único `OWNER` activo con una cuenta que puede entrar. También archivados,
 * y aunque no haya nadie más: ni se borran ni se dejan huérfanos sin decirlo.
 */
async function soleOwnerships(db: Kysely<DB>, userId: string, memberships: readonly Membership[], options: { lock?: boolean } = {}): Promise<Array<{ id: string; name: string; canTransfer: boolean }>> {
  const owned = memberships.filter((item) => item.isOwner && !item.isPersonal);
  if (owned.length === 0) return [];
  const query = db
    .selectFrom("core_member as m")
    .innerJoin("core_user as u", "u.id", "m.userId")
    .select(["m.householdId", "m.role"])
    .where("m.householdId", "in", owned.map((item) => item.householdId))
    .where("m.status", "=", "ACTIVE")
    .where("m.userId", "!=", userId)
    // Quien tiene la cuenta desactivada no puede entrar: no cuenta como propietario ni puede recibirlo.
    .where("u.disabledAt", "is", null)
    .orderBy("u.id");
  // Al borrar, bloqueadas: desactivar a la vez al otro propietario dejaría el hogar sin nadie que entre.
  const others = await (options.lock ? query.forShare("u") : query).execute();
  return owned
    .map((item) => ({ item, rest: others.filter((other) => other.householdId === item.householdId) }))
    .filter(({ rest }) => !rest.some((other) => other.role === "OWNER"))
    // Un invitado no puede recibir la propiedad.
    .map(({ item, rest }) => ({ id: item.householdId, name: item.householdName, canTransfer: rest.some((other) => other.role !== "GUEST") }));
}

/** Qué pasaría al borrar mi cuenta y qué lo impide (`me.removalCheck`). Solo lee. */
export async function checkAccountRemoval(call: IdentityCall): Promise<AccountRemovalCheck> {
  const userId = requireWebActor(call.actor);
  const root = getRootDb();
  const identity = await identityMethod(call);
  const memberships = await membershipsOf(root, userId);
  const blockers = await soleOwnerships(root, userId, open(memberships));
  const waiting = memberships.filter((item) => item.isOwner && item.removalDueAt !== null);
  const onlyMine = await soleOwnerships(root, userId, waiting);
  const isAdmin = await isActiveInstanceAdmin(userId);
  return {
    ...identity,
    blockers,
    lastAdmin: isAdmin && !(await hasAnotherAdmin(root, userId)),
    sharedHouseholds: memberships
      .filter((item) => item.isActive && !item.isPersonal && item.removalDueAt === null && !blockers.some((blocker) => blocker.id === item.householdId))
      .map((item) => ({ id: item.householdId, name: item.householdName })),
    personalHouseholdId: memberships.find((item) => item.isPersonal)?.householdId ?? null,
    pendingRemovals: waiting.map((item) => ({ id: item.householdId, name: item.householdName, recoverable: !onlyMine.some((mine) => mine.id === item.householdId) })),
  };
}

/** Hogares en los que tiene ficha o que creó, en el orden en que se bloquean. */
async function householdIdsOf(trx: Transaction<DB>, userId: string): Promise<string[]> {
  const rows = await trx
    .selectFrom("core_household as h")
    .select("h.id")
    .where((eb) => eb.or([eb("h.createdByUserId", "=", userId), eb("h.id", "in", eb.selectFrom("core_member as m").select("m.householdId").where("m.userId", "=", userId))]))
    .orderBy("h.id")
    .execute();
  return rows.map((row) => row.id);
}

/** Toma todos los bloqueos y devuelve las pertenencias, ya fijas. */
async function lockEverything(trx: Transaction<DB>, userId: string): Promise<{ memberships: Membership[]; isAdmin: boolean }> {
  await sql`select set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`.execute(trx);
  const isAdmin = await isActiveInstanceAdmin(userId, trx);
  if (isAdmin) {
    await lockInstanceAdmins(trx, userId).catch((error: unknown) => {
      // Ha dejado de administrar mientras esperaba.
      throw error instanceof NotFoundError ? new ChangedMeanwhile() : error;
    });
  }
  const householdIds = await householdIdsOf(trx, userId);
  if (householdIds.length > 0) await trx.selectFrom("core_household").select("id").where("id", "in", householdIds).orderBy("id").forUpdate().execute();
  await trx.selectFrom("core_two_factor").select("id").where("userId", "=", userId).forUpdate().execute();
  // `FOR UPDATE`, no `NO KEY UPDATE`: frena también a quien solo inserta algo que la referencia.
  const user = await trx.selectFrom("core_user").select("isInstanceAdmin").where("id", "=", userId).forUpdate().executeTakeFirst();
  const settled = await householdIdsOf(trx, userId);
  if (settled.length !== householdIds.length || settled.some((id, index) => id !== householdIds[index])) throw new ChangedMeanwhile();
  if (user && user.isInstanceAdmin !== isAdmin) throw new ChangedMeanwhile();
  return { memberships: await membershipsOf(trx, userId), isAdmin };
}

/** Lo que apunta a la persona sin clave foránea, o la tiene sin que baste (cabecera de este fichero). */
async function forgetPerson(trx: Transaction<DB>, userId: string, memberships: readonly Membership[], options: { now: Date; anonymousName: string | null }): Promise<void> {
  const { now, anonymousName } = options;
  const memberIds = memberships.filter((item) => !item.isPersonal).map((item) => item.memberId);
  if (memberIds.length > 0) {
    await trx.deleteFrom("core_notification").where("recipientMemberId", "in", memberIds).execute();
    await trx
      .updateTable("core_household_export")
      .set({ expiresAt: sql<Date>`greatest(${now}::timestamptz, "readyAt" + interval '1 millisecond')` })
      .where("requestedByMemberId", "in", memberIds)
      .where("status", "=", "READY")
      .execute();
    await trx.updateTable("core_household_export").set({ status: "FAILED", error: "NOT_ALLOWED" }).where("requestedByMemberId", "in", memberIds).where("status", "in", ["PENDING", "RUNNING"]).execute();
    // También las fichas de los hogares que ya había dejado: nadie las recupera y llevan el nombre elegido.
    await trx
      .updateTable("core_member")
      .set({ userId: null, avatar: null, preferences: null, updatedAt: now, ...(anonymousName === null ? {} : { displayName: anonymousName }) })
      .where("id", "in", memberIds)
      .execute();
  }
  await trx.updateTable("core_household").set({ removalRequestedByUserId: null }).where("removalRequestedByUserId", "=", userId).execute();
  await trx.updateTable("core_household").set({ createdByUserId: null }).where("createdByUserId", "=", userId).execute();
  await trx.deleteFrom("core_idempotency_key").where("actorUserId", "=", userId).execute();
  await deletePendingChallenges(trx, userId);
  await trx.deleteFrom("core_verification").where("value", "=", userId).execute();
  await sql`delete from "core_rate_limit" where right("key", ${userId.length + 1}) = ${`:${userId}`}`.execute(trx);
  await sql`update "core_security_event" set "detail" = jsonb_set("detail", '{byUserId}', 'null') where "detail" ->> 'byUserId' = ${userId} and "userId" <> ${userId}`.execute(trx);
}

async function removeOnce(identity: ConfirmedIdentity, input: AccountRemoveInput, options: { anonymousName: string; now: Date }): Promise<void> {
  const { userId } = identity;
  const { now } = options;
  const anonymousName = input.memberName === "anonymize" ? options.anonymousName : null;
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      const { memberships, isAdmin } = await lockEverything(trx, userId);
      await identity.recheck(trx);
      const blockers = await soleOwnerships(trx, userId, open(memberships), { lock: true });
      if (blockers.length > 0) {
        throw new PolicyError("SOLE_OWNER", "Es la única persona propietaria de algún hogar", { households: blockers.map(({ id, name }) => ({ id, name })) });
      }
      if (isAdmin) await assertAnotherAdmin(trx, userId);

      // Por el miembro que las creó: antes de que deje de ser suyo.
      await revokeUserInvites(trx, userId, now);
      for (const { householdId, memberId, isActive, isPersonal } of memberships) {
        if (isPersonal || !isActive) continue;
        await applyDeparture(
          { db: tenantDb(trx, householdId), global: trx },
          {
            member: { id: memberId, userId },
            reason: "ACCOUNT_DELETED",
            ...(anonymousName === null ? {} : { displayName: anonymousName }),
            source: { householdId, actor: { kind: "user", memberId }, now },
            actorMemberId: memberId,
          },
        );
      }
      await forgetPerson(trx, userId, memberships, { now, anonymousName });
      for (const { householdId, isPersonal } of memberships) if (isPersonal) await deleteHousehold(trx, householdId, { now });
      await trx.deleteFrom("core_user").where("id", "=", userId).execute();
    });
}

const isRetryable = (error: unknown) => error instanceof ChangedMeanwhile || RETRYABLE.has(String((error as { code?: unknown } | null)?.code));

/**
 * Borra la cuenta del actor (`me.remove`): solo con sesión web y demostrando quién es. O todo o nada.
 * Ningún gasto, asiento, saldo ni registro de un hogar compartido cambia: siguen siendo de su ficha, que
 * se queda sin cuenta. `anonymousName`: «Antiguo miembro», ya traducido.
 */
export async function removeAccount(call: IdentityCall, input: AccountRemoveInput, options: { anonymousName: string }): Promise<{ removed: true }> {
  const identity = await confirmIdentity(call, input.password);
  for (let attempt = 1; ; attempt += 1) {
    try {
      await removeOnce(identity, input, { ...options, now: call.now });
      break;
    } catch (error) {
      if (!isRetryable(error)) throw error;
      if (attempt >= MAX_ATTEMPTS) throw new ConflictError("Hay cambios en curso en la cuenta o en sus hogares");
      await new Promise((resolve) => setTimeout(resolve, 20 + Math.random() * 100));
    }
  }
  logger.info("cuenta borrada");
  await requestFilePurge();
  return { removed: true };
}
