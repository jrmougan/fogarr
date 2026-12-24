import { NotFoundError } from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import {
  canBeGuardian,
  canHaveGuardians,
  guardianTransferEntries,
  transfersForChange,
  type GuardianTransfer,
  type StoredTransfer,
} from "@fogarr/module-expenses/domain/guardians";
import { ledgerContributionChange } from "@fogarr/module-expenses/domain/ledger";
import type { MemberGuardiansSetInput, MemberProfile } from "@fogarr/module-expenses/domain/types";
import { sumInt, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { EventHandler, HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ExpenseInputError, requireActiveHousehold } from "./errors";
import type { ExpenseShares } from "./expenses.repo";
import { accountIds, contributionsOf, ledgerBalances, publishGuardianTransfer, type TransferOrigin } from "./ledger";
import { GUARDIAN_DEBT_LOCK } from "./locks";
import { loadGuardians, loadMembers } from "./members";
import { cancelSettlementEmail, settlementRef } from "./settlement-notices";
import { loadMemberProfiles } from "./settings.service";

/**
 * Bloquea el hogar en exclusiva. Todo el que escribe un gasto lo tiene en `FOR KEY SHARE` antes de leer
 * miembros y tutores (`lockActiveMembers`), y toda alta, baja o vinculación de una cuenta, en `FOR UPDATE`:
 * ninguno ve los tutores a medias, y dos cambios van de uno en uno. Es el PRIMER bloqueo de la
 * transacción: no se cruza con nadie.
 */
async function lockHousehold(tx: TenantDb): Promise<void> {
  const household = await tx.selectFrom("core_household").select("removalDueAt").forUpdate().executeTakeFirst();
  if (!household || household.removalDueAt !== null) throw closedHousehold();
}

/** Se ha cerrado para borrarse mientras tanto (RF-NUC-28): para quien lo pide ya no existe. */
const closedHousehold = () => new NotFoundError("Hogar no encontrado");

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
    if (after.length > 0) {
      await cancelProposals(ctx, tx, dependent.id);
      // Antes que la clave (`GUARDIAN_DEBT_LOCK`).
      await accountIds(tx, [dependent.id, ...after], ctx.now);
    }
    await settleGuardianDebts(tx, [dependent.id], ctx.now, { contributionsChanged: false });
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
 * Bloquea el hogar (`FOR KEY SHARE`: nadie cambia miembros ni tutores) y dice qué día es en él; 404 si se ha
 * cerrado para borrarse. Va antes de la
 * clave de los traspasos, siempre.
 */
async function householdToday(tx: TenantDb, now: Date): Promise<string> {
  const household = await tx.selectFrom("core_household").select(["timezone", "removalDueAt"]).forKeyShare().executeTakeFirst();
  if (!household || household.removalDueAt !== null) throw closedHousehold();
  return todayIn(household.timezone, now);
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

/** Lo que un miembro ha declarado pagar y está por confirmar. Una propuesta de fogarr al saldar cuentas no la ha declarado nadie. */
async function declaredCents(tx: TenantDb, memberId: string): Promise<number> {
  const row = await tx.selectFrom("expenses_settlement").select((eb) => sumInt(eb, "amountCents").as("cents")).where("fromMemberId", "=", memberId).where("status", "=", "PENDING").where("origin", "=", "DECLARED").executeTakeFirst();
  return row?.cents ?? 0;
}

/**
 * Al nombrarle tutores a un miembro se cancelan las propuestas que fogarr le hizo al saldar cuentas: ya no las paga
 * él. Con el hogar bloqueado en exclusiva.
 */
async function cancelProposals(ctx: HouseholdContext, tx: TenantDb, dependentMemberId: string): Promise<void> {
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
    await cancelSettlementEmail(tx, id);
    await emit(
      ctx,
      "expenses.settlement.cancelled",
      { settlementId: id },
      {
        tx,
        ref: settlementRef(id),
        summaryParams: { from: { member: fromMemberId }, to: { member: toMemberId } },
        changes: { status: { from: "PENDING", to: "CANCELLED" } },
      },
    );
  }
}

/** TODOS los traspasos de un miembro, en el orden en que se escribieron. */
function storedTransfers(tx: TenantDb, memberId: string): Promise<StoredTransfer[]> {
  return tx
    .selectFrom("expenses_guardian_transfer")
    .select(["debtId", "opens", "supportId", "supportCents", "triggerId", "triggerCents", "guardianMemberId", "amountCents"])
    .where("dependentMemberId", "=", memberId)
    .orderBy("seq")
    .execute();
}

/**
 * ÚNICO sitio que decide qué se traspasa (`transfersForChange`) y lo escribe, y responde lo escrito. `memberIds`:
 * aquellos a los que ha cambiado el saldo, lo declarado o los tutores; `editedId`, el gasto, solo si se ha editado.
 * Va dentro de la transacción del cambio y DESPUÉS de sus escrituras. No hace nada por quien no tiene tutores ni
 * los tuvo: con el hogar bloqueado nadie se los pone mientras tanto.
 */
async function settleGuardianDebts(tx: TenantDb, memberIds: readonly string[], now: Date, { contributionsChanged, editedId = null }: { contributionsChanged: boolean; editedId?: string | null }): Promise<GuardianTransfer[]> {
  if (memberIds.length === 0) return [];
  const date = await householdToday(tx, now);
  const guardians = await loadGuardians(tx, await loadMembers(tx));
  const known = new Set((await assumedDebts(tx, memberIds)).map((row) => row.dependentMemberId));
  const affected = memberIds.filter((memberId) => guardians.has(memberId) || known.has(memberId));
  if (affected.length === 0) return [];

  await tx.lockKey(GUARDIAN_DEBT_LOCK);
  // Un traspaso no cambia el saldo de otro miembro con tutores: un tutor tiene cuenta y ellos no.
  const balances = await ledgerBalances(tx);
  const written: Array<GuardianTransfer & TransferOrigin> = [];
  for (const dependentMemberId of affected) {
    const stored = await storedTransfers(tx, dependentMemberId);
    const { adjusted, opened } = transfersForChange({
      dependentMemberId,
      guardianIds: guardians.get(dependentMemberId) ?? [],
      stored,
      contributions: await contributionsOf(tx, dependentMemberId),
      contributionsChanged,
      editedId,
      balanceCents: balances.get(dependentMemberId) ?? 0,
      pendingOutCents: await declaredCents(tx, dependentMemberId),
    });
    const debts = new Map(stored.map(({ guardianMemberId: _guardian, amountCents: _amount, ...origin }) => [origin.debtId, origin]));
    for (const transfer of adjusted) {
      const origin = debts.get(transfer.debtId);
      if (!origin) throw new Error("El ajuste es de una deuda que no está guardada");
      written.push({ ...origin, ...transfer, opens: false });
    }
    for (const { transfers, ...origin } of opened) {
      const debtId = createId();
      written.push(...transfers.map((transfer) => ({ ...origin, ...transfer, debtId, opens: true })));
    }
  }
  for (const transfer of written) await publishGuardianTransfer(tx, { ...transfer, date }, now);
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
  const transfers = await settleGuardianDebts(tx, Object.keys(change.to), now, { contributionsChanged: true, editedId: after && expenseId });
  return transfers.length === 0 ? change : ledgerContributionChange(previous, next, transfers.flatMap(guardianTransferEntries));
}

/**
 * Tras confirmar, anular, cancelar o rechazar un pago, o bajar su importe, con su asiento ya publicado: cambia el
 * saldo de los dos (`ledgerChanged`), o deja sin declarar algo que quien iba a pagar quizá debe.
 */
export async function rebalancePayment(tx: TenantDb, payment: { fromMemberId: string; toMemberId: string }, ledgerChanged: boolean, now: Date): Promise<void> {
  // Un pago solo cuenta como aportación de quien lo cobra (`contributionsOf`): a quien paga no se le recalcula lo asumido.
  await settleGuardianDebts(tx, [payment.fromMemberId], now, { contributionsChanged: false });
  await settleGuardianDebts(tx, [payment.toMemberId], now, { contributionsChanged: ledgerChanged });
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
