import { NotFoundError } from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { canBeGuardian, canHaveGuardians, debtTransfers, guardianTransferEntries, returnedTransfers, type GuardianTransfer } from "@fogarr/module-expenses/domain/guardians";
import { ledgerContributionChange } from "@fogarr/module-expenses/domain/ledger";
import { pendingTotals } from "@fogarr/module-expenses/domain/settlements";
import type { MemberGuardiansSetInput, MemberProfile } from "@fogarr/module-expenses/domain/types";
import { sumInt, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { EventHandler, HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ExpenseInputError, requireActiveHousehold } from "./errors";
import type { ExpenseShares } from "./expenses.repo";
import { ledgerBalances, publishGuardianTransfer } from "./ledger";
import { GUARDIAN_DEBT_LOCK } from "./locks";
import { loadGuardians, loadMembers } from "./members";
import { loadMemberProfiles } from "./settings.service";

/**
 * Bloquea el hogar en exclusiva. Todo el que escribe un gasto lo tiene en `FOR KEY SHARE` antes de leer
 * miembros y tutores (`lockActiveMembers`), y toda alta, baja o vinculación de una cuenta, en `FOR UPDATE`:
 * ninguno ve los tutores a medias, y dos cambios van de uno en uno. Es el PRIMER bloqueo de la
 * transacción: no se cruza con nadie.
 */
async function lockHousehold(tx: TenantDb): Promise<void> {
  await tx.selectFrom("core_household").select("id").forUpdate().execute();
}

/**
 * Fija los tutores económicos de un miembro sin cuenta (RF-GAS-19): la lista COMPLETA; vacía, los quita. Los
 * gastos que ya hay conservan a quién se cargaron. Lo que el miembro deba lo asumen AHORA, con su
 * asiento (CA4): desde entonces es suyo, y cambiarlos después no lo mueve.
 */
export async function setGuardians(ctx: HouseholdContext, input: MemberGuardiansSetInput & { memberId: string }): Promise<MemberProfile> {
  requirePermission(ctx, "expenses.settings.manage");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    await lockHousehold(tx);
    const members = await loadMembers(tx);
    const dependent = members.find((member) => member.id === input.memberId);
    // Un miembro de otro hogar, uno que no existe y uno que ya salió dan la misma respuesta.
    if (!dependent?.active) throw new NotFoundError("Miembro no encontrado");
    if (!canHaveGuardians(dependent)) throw new ExpenseInputError("DEPENDENT_HAS_ACCOUNT", "Solo puede tener tutores un miembro sin cuenta");
    // En orden canónico y sin repetidos.
    const wanted = members.filter((member) => input.guardianMemberIds.includes(member.id));
    if (wanted.length !== new Set(input.guardianMemberIds).size || !wanted.every(canBeGuardian)) {
      throw new ExpenseInputError("GUARDIAN_INVALID", "Un tutor debe ser un miembro activo del hogar con cuenta");
    }

    const before = (await loadGuardians(tx, members)).get(dependent.id) ?? [];
    const after = wanted.map((member) => member.id);
    // Se sustituyen TODAS las filas, también la de un tutor que salió: si volviera, no debe serlo otra vez sin que nadie lo pida.
    await tx.deleteFrom("expenses_member_guardian").where("dependentMemberId", "=", dependent.id).execute();
    if (after.length > 0) {
      await tx
        .insertInto("expenses_member_guardian")
        .values(after.map((guardianMemberId) => ({ id: createId(), dependentMemberId: dependent.id, guardianMemberId, createdAt: ctx.now })))
        .execute();
    }
    await settleGuardianDebts(tx, { memberIds: [dependent.id], now: ctx.now });
    if (before.join() !== after.join()) {
      await emit(
        ctx,
        "expenses.memberProfile.guardiansChanged",
        { memberId: dependent.id },
        {
          tx,
          ref: { moduleId: "core", entityType: "member", entityId: dependent.id },
          summaryParams: { member: { member: dependent.id } },
          changes: { guardians: { from: before, to: after } },
        },
      );
    }
    const profile = (await loadMemberProfiles(tx)).find((item) => item.memberId === dependent.id);
    if (!profile) throw new Error("El perfil recién escrito no aparece");
    return profile;
  });
}

// ---------------------------------------------------------------------------------------
// Lo que un miembro con tutores deba en el libro pasa a ellos (RF-GAS-19 CA4)

/**
 * Bloquea el hogar (`FOR KEY SHARE`: nadie cambia miembros ni tutores) y dice qué día es en él. Va antes de la
 * clave de los traspasos, siempre.
 */
async function householdToday(tx: TenantDb, now: Date): Promise<string> {
  const { timezone } = await tx.selectFrom("core_household").select("timezone").forKeyShare().executeTakeFirstOrThrow();
  return todayIn(timezone, now);
}

/** Neto que cada tutor, de hoy o de antes, ha asumido por cada miembro. */
export function assumedDebts(db: TenantDb, dependentIds?: readonly string[]) {
  const query = db.selectFrom("expenses_guardian_transfer").select((eb) => ["dependentMemberId", "guardianMemberId", sumInt(eb, "amountCents").as("amountCents")]);
  return (dependentIds ? query.where("dependentMemberId", "in", [...dependentIds]) : query)
    .groupBy(["dependentMemberId", "guardianMemberId"])
    .orderBy("dependentMemberId")
    .orderBy("guardianMemberId")
    .execute();
}

/** Todo lo que un miembro ha podido llegar a deber: sus partes sin cargar a nadie y lo que ha cobrado. */
async function everOwed(tx: TenantDb, memberId: string): Promise<number> {
  const parts = await tx.selectFrom("expenses_split").select((eb) => sumInt(eb, "amountCents").as("cents")).where("memberId", "=", memberId).executeTakeFirst();
  const charged = await tx.selectFrom("expenses_split_charge").select((eb) => sumInt(eb, "amountCents").as("cents")).where("dependentMemberId", "=", memberId).executeTakeFirst();
  const received = await tx.selectFrom("expenses_settlement").select((eb) => sumInt(eb, "amountCents").as("cents")).where("toMemberId", "=", memberId).where("status", "=", "CONFIRMED").executeTakeFirst();
  return (parts?.cents ?? 0) - (charged?.cents ?? 0) + (received?.cents ?? 0);
}

/** Escribe unos traspasos y los suma a `balances`, el saldo de cada miembro que lleva quien llama. */
async function publishTransfers(tx: TenantDb, transfers: readonly GuardianTransfer[], balances: Map<string, number>, at: { date: string; now: Date; expenseId?: string }): Promise<void> {
  for (const transfer of transfers) {
    await publishGuardianTransfer(tx, { ...transfer, date: at.date, expenseId: at.expenseId ?? null }, at.now);
    for (const entry of guardianTransferEntries(transfer)) balances.set(entry.memberId, (balances.get(entry.memberId) ?? 0) + entry.amountCents);
  }
}

/** Con la clave tomada: cada uno de estos miembros deja de deber lo que no tenga declarado y por confirmar. */
async function assumeDebts(tx: TenantDb, guarded: ReadonlyArray<readonly [string, readonly string[]]>, balances: Map<string, number>, at: { date: string; now: Date; expenseId?: string }): Promise<GuardianTransfer[]> {
  if (guarded.length === 0) return [];
  const pending = pendingTotals(await tx.selectFrom("expenses_settlement").select(["fromMemberId", "toMemberId", "amountCents"]).where("status", "=", "PENDING").execute());
  const transfers = guarded.flatMap(([memberId, ids]) => debtTransfers({ memberId, balanceCents: balances.get(memberId) ?? 0, pendingOutCents: pending.get(memberId)?.pendingOutCents ?? 0 }, ids));
  await publishTransfers(tx, transfers, balances, at);
  return transfers;
}

export interface GuardianDebtOptions {
  now: Date;
  /** Solo estos miembros; sin decirlo, todos los que tienen tutores. */
  memberIds?: readonly string[];
  /**
   * Al anular un pago, quien lo había cobrado. Haberlo cobrado pudo dejarle debiendo algo que asumieron sus
   * tutores: lo que pase de cuanto él haya podido deber se les devuelve.
   */
  voidedReceiver?: string;
}

/**
 * Cada miembro con tutores deja de deber: lo que deba en el libro, menos lo que tenga declarado y por
 * confirmar, lo asumen ellos con su asiento. Se llama DESPUÉS de las escrituras y dentro de su transacción,
 * en TODO lo que pueda bajar su saldo o lo que tiene declarado; los gastos, con `rebalanceGuardians`. Un alta
 * no lo necesita: la parte de quien tiene tutores nace cargada a ellos.
 */
export async function settleGuardianDebts(tx: TenantDb, options: GuardianDebtOptions): Promise<void> {
  const { now, memberIds, voidedReceiver } = options;
  const date = await householdToday(tx, now);
  const guarded = [...(await loadGuardians(tx, await loadMembers(tx)))].filter(([memberId]) => memberIds?.includes(memberId) ?? true);
  if (guarded.length === 0 && (voidedReceiver === undefined || (await assumedDebts(tx, [voidedReceiver])).length === 0)) return;
  await tx.lockKey(GUARDIAN_DEBT_LOCK);
  const balances = await ledgerBalances(tx);
  if (voidedReceiver !== undefined) {
    const assumed = await assumedDebts(tx, [voidedReceiver]);
    const excess = assumed.reduce((sum, row) => sum + row.amountCents, 0) - (await everOwed(tx, voidedReceiver));
    await publishTransfers(tx, returnedTransfers({ memberId: voidedReceiver, balanceCents: balances.get(voidedReceiver) ?? 0 }, excess, assumed), balances, { date, now });
  }
  await assumeDebts(tx, guarded, balances, { date, now });
}

/** Un gasto tal como estaba o como queda. */
type ExpenseState = { amountCents: number; paidByMemberId: string; shares: ExpenseShares };

const ledgerShape = (state: ExpenseState) => ({ amountCents: state.amountCents, paidByMemberId: state.paidByMemberId, splits: state.shares.parts, charges: state.shares.charges });

/** Las partes de las que responde el propio miembro: las que no se cargaron a nadie. */
function ownParts(state: ExpenseState | null): Map<string, number> {
  const charged = new Set(state?.shares.charges.map((charge) => charge.dependentMemberId));
  return new Map(state?.shares.parts.filter((part) => !charged.has(part.memberId)).map((part) => [part.memberId, part.amountCents]));
}

/**
 * Lo mismo tras editar o borrar (`after` nulo) un gasto, con su asiento ya publicado o borrado. Antes de asumir,
 * devuelve: si baja una parte que el miembro tenía a su cargo y sus tutores (los de hoy o los de antes) ya la
 * habían asumido, recuperan lo que él ya no debía. Responde el rastro del saldo (RF-GAS-34 CA6), traspasos incluidos.
 */
export async function rebalanceGuardians(tx: TenantDb, expenseId: string, before: ExpenseState, after: ExpenseState | null, now: Date): Promise<ReturnType<typeof ledgerContributionChange>> {
  const [previous, next] = [ledgerShape(before), after && ledgerShape(after)];
  const change = ledgerContributionChange(previous, next);
  const parts = ownParts(after);
  const released = [...ownParts(before)].flatMap(([memberId, cents]) => (cents > (parts.get(memberId) ?? 0) ? [{ memberId, cents: cents - (parts.get(memberId) ?? 0) }] : []));
  const lowered = Object.keys(change?.to ?? {}).filter((memberId) => (change?.to[memberId] ?? 0) < (change?.from[memberId] ?? 0));
  if (released.length === 0 && lowered.length === 0) return change;

  const date = await householdToday(tx, now);
  const guardians = await loadGuardians(tx, await loadMembers(tx));
  const guarded = [...guardians].filter(([memberId]) => lowered.includes(memberId));
  const releasedIds = released.map((item) => item.memberId);
  // A quien no tiene tutores nadie puede asumirle nada mientras tanto (el hogar está bloqueado): basta mirar sin la clave.
  const returns = released.length > 0 && (releasedIds.some((memberId) => guardians.has(memberId)) || (await assumedDebts(tx, releasedIds)).length > 0);
  if (guarded.length === 0 && !returns) return change;

  await tx.lockKey(GUARDIAN_DEBT_LOCK);
  const balances = await ledgerBalances(tx);
  const at = { date, now, expenseId };
  const transfers: GuardianTransfer[] = [];
  if (returns) {
    const assumed = await assumedDebts(tx, releasedIds);
    transfers.push(...released.flatMap(({ memberId, cents }) => returnedTransfers({ memberId, balanceCents: balances.get(memberId) ?? 0 }, cents, assumed.filter((row) => row.dependentMemberId === memberId))));
    await publishTransfers(tx, transfers, balances, at);
  }
  transfers.push(...(await assumeDebts(tx, guarded, balances, at)));
  return ledgerContributionChange(previous, next, transfers.flatMap(guardianTransferEntries));
}

// ---------------------------------------------------------------------------------------
// Bajas y cuentas nuevas (RF-GAS-19 CA5)

/**
 * Quien sale del hogar, o se une a él, deja de tener y de ser tutor: volver con una invitación no devuelve la
 * tutela, y un miembro que ya tiene cuenta responde de lo suyo. Mientras llega este aviso ya no cuentan
 * (`effectiveGuardians`). Solo quita lo anterior al hecho: lo que se fije después de volver se respeta.
 */
export const onMembershipChanged: EventHandler = async ({ db, payload, occurredAt }) => {
  const { memberId } = payload as { memberId: string };
  await db
    .deleteFrom("expenses_member_guardian")
    .where((eb) => eb.or([eb("dependentMemberId", "=", memberId), eb("guardianMemberId", "=", memberId)]))
    .where("createdAt", "<", occurredAt)
    .execute();
};

/** Al activar el módulo: lo mismo con quien ya no puede tener o ser tutor, cuyos avisos el bus no repite. */
export async function releaseMissedGuardians(ctx: HouseholdContext): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const rows = await tx.selectFrom("expenses_member_guardian").select(["id", "dependentMemberId", "guardianMemberId"]).execute();
    if (rows.length === 0) return;
    const members = new Map((await loadMembers(tx)).map((member) => [member.id, member]));
    const valid = (memberId: string, rule: typeof canBeGuardian) => {
      const member = members.get(memberId);
      return member !== undefined && rule(member);
    };
    const stale = rows.filter((row) => !valid(row.dependentMemberId, canHaveGuardians) || !valid(row.guardianMemberId, canBeGuardian)).map((row) => row.id);
    if (stale.length > 0) await tx.deleteFrom("expenses_member_guardian").where("id", "in", stale).execute();
    await settleGuardianDebts(tx, { now: ctx.now });
  });
}
