import { LedgerError, paymentPlan } from "@fogarr/module-expenses/domain/ledger";
import { pendingTotals, projectedBalance } from "@fogarr/module-expenses/domain/settlements";
import { showsInBalances } from "@fogarr/module-expenses/domain/policy";
import type { Balances } from "@fogarr/module-expenses/domain/types";
import { logger, type HouseholdContext } from "@/core/kernel";
import { LedgerInconsistentError } from "./errors";
import { ledgerBalances } from "./ledger";
import { loadMembers } from "./members";

/**
 * Saldos del hogar y plan «quién paga a quién» (RF-GAS-35 y RF-GAS-36). El saldo de cada
 * miembro es la suma de sus entradas del libro mayor, agregada en la base de datos; el
 * permiso de lectura (`expenses.balance.read`) lo aplica la cadena de guardas.
 *
 * Junto a cada saldo va lo pendiente de confirmar (RF-GAS-35 CA4) y el plan se calcula
 * sobre el saldo PROYECTADO, el que quedaría si se confirmaran los pagos pendientes: quien
 * ya ha declarado un pago no vuelve a ver esa deuda en el plan (evita pagos dobles).
 *
 * Miembros, libro y pagos pendientes se leen en UNA instantánea (transacción REPEATABLE
 * READ de solo lectura): una confirmación que llegue entre dos lecturas no se cuenta dos
 * veces (en el libro y como pendiente) ni ninguna, y el plan que propone «Declarar pago»
 * es el de un único instante.
 */
export async function getBalances(ctx: HouseholdContext): Promise<Balances> {
  const { members, balances, pending } = await ctx.db.transaction(
    async (tx) => ({
      // En secuencia: una transacción es una sola conexión.
      members: await loadMembers(tx),
      balances: await ledgerBalances(tx),
      pending: await tx.selectFrom("expenses_settlement").select(["fromMemberId", "toMemberId", "amountCents"]).where("status", "=", "PENDING").execute(),
    }),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  const totals = pendingTotals(pending);
  const rows = members
    .map((member) => {
      const balanceCents = balances.get(member.id) ?? 0;
      const own = totals.get(member.id);
      return { member, balanceCents, pendingOutCents: own?.pendingOutCents ?? 0, pendingInCents: own?.pendingInCents ?? 0, projectedCents: projectedBalance(balanceCents, own) };
    })
    // Quién aparece (activos siempre; ex miembros solo con saldo) lo decide la política del
    // dominio. Un ex miembro con el saldo a cero pero con pagos pendientes sigue apareciendo:
    // si no, los proyectados no sumarían cero.
    .filter((row) => showsInBalances({ active: row.member.active, balanceCents: row.balanceCents }) || row.projectedCents !== 0 || row.pendingOutCents !== 0 || row.pendingInCents !== 0)
    .map(({ member, ...amounts }) => ({
      memberId: member.id,
      displayName: member.displayName,
      status: member.active ? ("ACTIVE" as const) : ("FORMER" as const),
      hasAccount: member.hasAccount,
      ...amounts,
    }));
  // El orden canónico de `rows` hace que el plan sea el mismo para todos los miembros.
  const plan = planOrFail(ctx, rows.map((row) => ({ memberId: row.memberId, balanceCents: row.projectedCents })));
  return { currency: ctx.household.currency, members: rows, plan, myDebts: plan.filter((payment) => payment.fromMemberId === ctx.member.id) };
}

/** `paymentPlan` solo falla si los saldos no suman cero: libro corrupto, error explícito. */
function planOrFail(ctx: HouseholdContext, balances: Parameters<typeof paymentPlan>[0]): ReturnType<typeof paymentPlan> {
  try {
    return paymentPlan(balances);
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error;
    logger.error({ householdId: ctx.household.id, reason: error.message }, "el libro mayor de Gastos no cuadra");
    throw new LedgerInconsistentError("El libro mayor del hogar no cuadra");
  }
}
