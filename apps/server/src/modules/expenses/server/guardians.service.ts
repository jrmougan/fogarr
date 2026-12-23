import { NotFoundError } from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import {
  canBeGuardian,
  canHaveGuardians,
  costOf,
  debtByExpense,
  guardianTransferEntries,
  openDebt,
  outstandingDebt,
  transfersForChange,
  type GuardianTransfer,
} from "@fogarr/module-expenses/domain/guardians";
import { ledgerContributionChange } from "@fogarr/module-expenses/domain/ledger";
import type { MemberGuardiansSetInput, MemberProfile } from "@fogarr/module-expenses/domain/types";
import { sumInt, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { EventHandler, HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ExpenseInputError, requireActiveHousehold } from "./errors";
import type { ExpenseShares } from "./expenses.repo";
import { accountIds, expenseContributions, ledgerBalances, publishGuardianTransfer, type TransferOrigin } from "./ledger";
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
    if (after.length > 0) await assumeDebt(ctx, tx, dependent.id, after);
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

async function publishTransfers(tx: TenantDb, transfers: ReadonlyArray<GuardianTransfer & TransferOrigin>, date: string, now: Date): Promise<void> {
  for (const transfer of transfers) await publishGuardianTransfer(tx, { ...transfer, date }, now);
}

/** Lo que un miembro ha declarado pagar y está por confirmar. Una propuesta de fogarr al saldar cuentas no la ha declarado nadie. */
async function declaredCents(tx: TenantDb, memberId: string): Promise<number> {
  const row = await tx.selectFrom("expenses_settlement").select((eb) => sumInt(eb, "amountCents").as("cents")).where("fromMemberId", "=", memberId).where("status", "=", "PENDING").where("origin", "=", "DECLARED").executeTakeFirst();
  return row?.cents ?? 0;
}

/**
 * Los tutores recién nombrados asumen lo que el miembro debe, una deuda por cada gasto del que viene. Las
 * propuestas que fogarr le hizo al saldar cuentas se cancelan: ya no las paga él. Con el hogar bloqueado en exclusiva.
 */
async function assumeDebt(ctx: HouseholdContext, tx: TenantDb, dependentMemberId: string, guardianIds: readonly string[]): Promise<void> {
  const proposals = await tx
    .selectFrom("expenses_settlement")
    .select(["id", "fromMemberId", "toMemberId"])
    .where("origin", "=", "CLOSING")
    .where("status", "=", "PENDING")
    .where("fromMemberId", "=", dependentMemberId)
    .orderBy("createdAt")
    .orderBy("id")
    .forUpdate()
    .execute();
  for (const { id, fromMemberId, toMemberId } of proposals) {
    await tx.updateTable("expenses_settlement").set({ status: "CANCELLED", resolvedByMemberId: ctx.member.id, resolvedAt: ctx.now, updatedAt: ctx.now }).where("id", "=", id).execute();
    await emit(
      ctx,
      "expenses.settlement.cancelled",
      { settlementId: id },
      {
        tx,
        ref: { moduleId: "expenses", entityType: "settlement", entityId: id },
        summaryParams: { from: { member: fromMemberId }, to: { member: toMemberId } },
        changes: { status: { from: "PENDING", to: "CANCELLED" } },
      },
    );
  }

  // Antes que la clave (`GUARDIAN_DEBT_LOCK`).
  await accountIds(tx, [dependentMemberId, ...guardianIds], ctx.now);
  await assumeOutstanding(tx, dependentMemberId, guardianIds, ctx.now);
}

/** Los tutores asumen lo que el miembro deba y no tenga declarado: una deuda por cada gasto del que viene, con lo que ese gasto le aporta. */
async function assumeOutstanding(tx: TenantDb, dependentMemberId: string, guardianIds: readonly string[], now: Date): Promise<void> {
  const date = await householdToday(tx, now);
  await tx.lockKey(GUARDIAN_DEBT_LOCK);
  const balances = await ledgerBalances(tx);
  const debt = outstandingDebt({ balanceCents: balances.get(dependentMemberId) ?? 0, pendingOutCents: await declaredCents(tx, dependentMemberId) });
  if (debt === 0) return;
  // De cada gasto, lo que no se haya asumido ya.
  const assumed = new Map<string | null, number>();
  for (const row of await storedTransfers(tx, dependentMemberId)) assumed.set(row.cause, (assumed.get(row.cause) ?? 0) + row.amountCents);
  const contributions = await expenseContributions(tx, dependentMemberId);
  const contributionOf = new Map(contributions.map((item) => [item.expenseId, item.amountCents]));
  const owed = contributions
    .map(({ expenseId, amountCents }) => ({ expenseId, amountCents: costOf(amountCents) - (assumed.get(expenseId) ?? 0) }))
    .filter((item) => item.amountCents > 0);
  const transfers = debtByExpense(debt, owed).flatMap(({ expenseId, amountCents }) => {
    const origin = { debtId: createId(), opens: true, contributionCents: expenseId === null ? 0 : (contributionOf.get(expenseId) ?? 0), expenseId, settlementId: null };
    return openDebt(dependentMemberId, amountCents, guardianIds).map((transfer) => ({ ...transfer, ...origin }));
  });
  await publishTransfers(tx, transfers, date, now);
}

/** TODOS los traspasos de un miembro, en el orden en que se escribieron. */
async function storedTransfers(tx: TenantDb, memberId: string) {
  const rows = await tx
    .selectFrom("expenses_guardian_transfer")
    .select(["debtId", "opens", "contributionCents", "expenseId", "settlementId", "guardianMemberId", "amountCents"])
    .where("dependentMemberId", "=", memberId)
    .orderBy("seq")
    .execute();
  return rows.map((row) => ({ ...row, cause: row.expenseId ?? row.settlementId }));
}

/**
 * Lo que cada gasto y cada pago cobrado aportan hoy al saldo de un miembro, sin traspasos, y todo lo que ha podido
 * deber: lo que le cuestan sus gastos y lo que ha cobrado.
 */
async function contributionsOf(tx: TenantDb, memberId: string): Promise<{ contributions: Map<string, number>; obligationsCents: number }> {
  const received = await tx.selectFrom("expenses_settlement").select(["id", "amountCents"]).where("toMemberId", "=", memberId).where("status", "=", "CONFIRMED").execute();
  const contributions = new Map([
    ...(await expenseContributions(tx, memberId)).map(({ expenseId, amountCents }) => [expenseId, amountCents] as const),
    ...received.map(({ id, amountCents }) => [id, -amountCents] as const),
  ]);
  return { contributions, obligationsCents: [...contributions.values()].reduce((sum, cents) => sum + costOf(cents), 0) };
}

/** El gasto o el pago que cambia. */
type Cause = { expenseId: string } | { settlementId: string };

/** Quiénes de estos tienen tutores (los de hoy) o los tuvieron y les asumieron algo. */
async function guardedAmong(tx: TenantDb, memberIds: readonly string[]): Promise<Array<{ memberId: string; guardianIds: readonly string[] }>> {
  if (memberIds.length === 0) return [];
  const guardians = await loadGuardians(tx, await loadMembers(tx));
  const known = new Set((await assumedDebts(tx, memberIds)).map((row) => row.dependentMemberId));
  return memberIds.filter((memberId) => guardians.has(memberId) || known.has(memberId)).map((memberId) => ({ memberId, guardianIds: guardians.get(memberId) ?? [] }));
}

/**
 * Cambia lo asumido por los tutores de los miembros a los que un gasto o un pago cambia el saldo, según
 * `transfersForChange`, y devuelve lo que ha escrito. Va dentro de la transacción del cambio y DESPUÉS de sus
 * escrituras. No hace nada por quien no tiene tutores ni los tuvo: con el hogar bloqueado nadie se los pone mientras tanto.
 */
async function applyChange(tx: TenantDb, cause: Cause, memberIds: readonly string[], now: Date): Promise<GuardianTransfer[]> {
  const date = await householdToday(tx, now);
  const affected = await guardedAmong(tx, memberIds);
  if (affected.length === 0) return [];

  await tx.lockKey(GUARDIAN_DEBT_LOCK);
  // Un traspaso no cambia el saldo de otro miembro con tutores: un tutor tiene cuenta y ellos no.
  const balances = await ledgerBalances(tx);
  const written: GuardianTransfer[] = [];
  const causeId = "expenseId" in cause ? cause.expenseId : cause.settlementId;
  for (const { memberId, guardianIds } of affected) {
    const stored = await storedTransfers(tx, memberId);
    const { contributions, obligationsCents } = await contributionsOf(tx, memberId);
    const { adjusted, opened } = transfersForChange({
      dependentMemberId: memberId,
      guardianIds,
      stored,
      contributions,
      balanceCents: balances.get(memberId) ?? 0,
      pendingOutCents: await declaredCents(tx, memberId),
      obligationsCents,
    });
    // Un ajuste puede ser de una deuda con otra causa: conserva la suya.
    const origins = new Map(stored.map(({ debtId, contributionCents, expenseId, settlementId }) => [debtId, { debtId, opens: false, contributionCents, expenseId, settlementId }]));
    const origin = { debtId: createId(), opens: true, contributionCents: contributions.get(causeId) ?? 0, expenseId: null, settlementId: null, ...cause };
    const transfers = [
      ...adjusted.map((transfer) => {
        const own = origins.get(transfer.debtId);
        if (!own) throw new Error("El ajuste es de una deuda que no está guardada");
        return { ...transfer, ...own };
      }),
      ...opened.map((transfer) => ({ ...transfer, ...origin })),
    ];
    await publishTransfers(tx, transfers, date, now);
    written.push(...transfers);
  }
  return written;
}

/** Un gasto tal como estaba o como queda. */
type ExpenseState = { amountCents: number; paidByMemberId: string; shares: ExpenseShares };

const ledgerShape = (state: ExpenseState) => ({ amountCents: state.amountCents, paidByMemberId: state.paidByMemberId, splits: state.shares.parts, charges: state.shares.charges });

/**
 * Tras editar o borrar (`after` nulo) un gasto, con su asiento ya publicado o borrado y su coste ya sincronizado
 * (`GUARDIAN_DEBT_LOCK`). Un alta no lo necesita: la parte de quien tiene tutores nace cargada a ellos.
 * Responde el rastro del saldo (RF-GAS-34 CA6), traspasos incluidos.
 */
export async function rebalanceGuardians(tx: TenantDb, expenseId: string, before: ExpenseState, after: ExpenseState | null, now: Date): Promise<ReturnType<typeof ledgerContributionChange>> {
  const [previous, next] = [ledgerShape(before), after && ledgerShape(after)];
  const change = ledgerContributionChange(previous, next);
  if (!change) return null;
  const transfers = await applyChange(tx, { expenseId }, Object.keys(change.to), now);
  return transfers.length === 0 ? change : ledgerContributionChange(previous, next, transfers.flatMap(guardianTransferEntries));
}

/**
 * Tras un cambio de un pago, con su asiento ya publicado. Confirmarlo baja el saldo de quien cobra; anularlo lo
 * repone y baja el de quien pagó; `UNDECLARED` (cancelarlo, rechazarlo o bajar su importe) deja sin declarar algo
 * que quien iba a pagar quizá debe.
 */
export async function rebalancePayment(
  tx: TenantDb,
  payment: { id: string; fromMemberId: string; toMemberId: string },
  change: "CONFIRMED" | "VOIDED" | "UNDECLARED",
  now: Date,
): Promise<void> {
  const { id: settlementId, fromMemberId, toMemberId } = payment;
  if (change !== "UNDECLARED") {
    await applyChange(tx, { settlementId }, change === "VOIDED" ? [toMemberId, fromMemberId] : [toMemberId], now);
    return;
  }
  await householdToday(tx, now);
  for (const { memberId, guardianIds } of await guardedAmong(tx, [fromMemberId])) if (guardianIds.length > 0) await assumeOutstanding(tx, memberId, guardianIds, now);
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
  });
}
