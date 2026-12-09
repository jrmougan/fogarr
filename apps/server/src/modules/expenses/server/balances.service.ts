import { paymentPlan } from "@fogarr/module-expenses/domain/ledger";
import { showsInBalances } from "@fogarr/module-expenses/domain/policy";
import type { Balances } from "@fogarr/module-expenses/domain/types";
import type { HouseholdContext } from "@/core/kernel";
import { ledgerBalances } from "./ledger";
import { loadMembers } from "./members";

/**
 * Saldos del hogar y plan «quién paga a quién» (RF-GAS-35 y RF-GAS-36). El saldo de cada
 * miembro es la suma de sus entradas del libro mayor, agregada en la base de datos; el
 * permiso de lectura (`expenses.balance.read`) lo aplica la cadena de guardas.
 *
 * Aún no hay liquidaciones: los pagos pendientes valen cero y el saldo proyectado coincide
 * con el real. Cuando existan (apartado 3.5), `pendingOutCents` y `pendingInCents` saldrán
 * de ellas y el plan se seguirá calculando sobre `projectedCents`.
 */
export async function getBalances(ctx: HouseholdContext): Promise<Balances> {
  const [members, balances] = await Promise.all([loadMembers(ctx.db), ledgerBalances(ctx.db)]);
  const rows = members
    .map((member) => ({ member, balanceCents: balances.get(member.id) ?? 0 }))
    // Quién aparece (activos siempre; ex miembros solo con saldo) lo decide la política del dominio.
    .filter(({ member, balanceCents }) => showsInBalances({ active: member.active, balanceCents }))
    .map(({ member, balanceCents }) => ({
      memberId: member.id,
      displayName: member.displayName,
      status: member.active ? ("ACTIVE" as const) : ("FORMER" as const),
      hasAccount: member.hasAccount,
      balanceCents,
      pendingOutCents: 0,
      pendingInCents: 0,
      projectedCents: balanceCents,
    }));
  // El orden canónico de `rows` hace que el plan sea el mismo para todos los miembros.
  const plan = paymentPlan(rows.map((row) => ({ memberId: row.memberId, balanceCents: row.projectedCents })));
  return { currency: ctx.household.currency, members: rows, plan, myDebts: plan.filter((payment) => payment.fromMemberId === ctx.member.id) };
}
