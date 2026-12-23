import { balancesForPlan } from "@fogarr/module-expenses/domain/guardians";
import { LedgerError, paymentPlan } from "@fogarr/module-expenses/domain/ledger";
import { pendingTotals, projectedBalance } from "@fogarr/module-expenses/domain/settlements";
import { showsInBalances } from "@fogarr/module-expenses/domain/policy";
import type { Balances } from "@fogarr/module-expenses/domain/types";
import { sumInt, type TenantDb } from "@/core/db";
import { logger, type HouseholdContext } from "@/core/kernel";
import { LedgerInconsistentError } from "./errors";
import { assumedDebts } from "./guardians.service";
import { ledgerBalances } from "./ledger";
import { loadGuardians, loadMembers } from "./members";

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
  const { members, plan } = await ctx.db.transaction((tx) => loadBalances(tx), { isolationLevel: "repeatable read", accessMode: "read only" });
  return { currency: ctx.household.currency, members, plan, myDebts: plan.filter((payment) => payment.fromMemberId === ctx.member.id) };
}

/**
 * Los saldos y el plan, dentro de una transacción de quien llama. `balanceCents` es siempre el del libro. Solo el
 * proyectado pasa a los tutores (RF-GAS-19) lo que un miembro quedaría debiendo al confirmarse lo pendiente.
 */
export async function loadBalances(tx: TenantDb): Promise<Pick<Balances, "members" | "plan">> {
  // En secuencia: una transacción es una sola conexión.
  const members = await loadMembers(tx);
  const guardians = await loadGuardians(tx, members);
  const ledger = await ledgerBalances(tx);
  const totals = pendingTotals(await tx.selectFrom("expenses_settlement").select(["fromMemberId", "toMemberId", "amountCents"]).where("status", "=", "PENDING").execute());
  const charges = await tx
    .selectFrom("expenses_split_charge")
    .select((eb) => ["guardianMemberId", "dependentMemberId", sumInt(eb, "amountCents").as("amountCents")])
    .where("amountCents", ">", 0)
    .groupBy(["guardianMemberId", "dependentMemberId"])
    .execute();

  const transfers = await assumedDebts(tx);
  const projected = balancesForPlan(members.map((member) => ({ memberId: member.id, balanceCents: projectedBalance(ledger.get(member.id) ?? 0, totals.get(member.id)) })), guardians);

  const rows = members
    .map((member, index) => {
      const own = totals.get(member.id);
      return {
        member,
        balanceCents: ledger.get(member.id) ?? 0,
        pendingOutCents: own?.pendingOutCents ?? 0,
        pendingInCents: own?.pendingInCents ?? 0,
        projectedCents: projected[index]?.balanceCents ?? 0,
      };
    })
    // Quién aparece (activos siempre; ex miembros solo con saldo) lo decide la política del
    // dominio. Un ex miembro con el saldo a cero pero con pagos pendientes sigue apareciendo:
    // si no, los proyectados no sumarían cero.
    .filter((row) => showsInBalances({ active: row.member.active, balanceCents: row.balanceCents }) || row.projectedCents !== 0 || row.pendingOutCents !== 0 || row.pendingInCents !== 0)
    .map(({ member, ...amounts }) => {
      const guardianMemberIds = guardians.get(member.id);
      const assumed = members.flatMap((dependent) => {
        const by = (rows: typeof charges) => rows.find((row) => row.guardianMemberId === member.id && row.dependentMemberId === dependent.id)?.amountCents ?? 0;
        const [amountCents, carriedCents] = [by(charges), Math.max(by(transfers), 0)];
        return amountCents > 0 || carriedCents > 0 ? [{ memberId: dependent.id, amountCents, carriedCents }] : [];
      });
      return {
        memberId: member.id,
        displayName: member.displayName,
        status: member.active ? ("ACTIVE" as const) : ("FORMER" as const),
        hasAccount: member.hasAccount,
        ...amounts,
        ...(guardianMemberIds ? { guardianMemberIds } : {}),
        ...(assumed.length > 0 ? { assumed } : {}),
      };
    });
  // El orden canónico de `rows` hace que el plan sea el mismo para todos los miembros.
  return { members: rows, plan: planOrFail(tx.householdId, rows.map((row) => ({ memberId: row.memberId, balanceCents: row.projectedCents }))) };
}

/** `paymentPlan` solo falla si los saldos no suman cero: libro corrupto, error explícito. */
function planOrFail(householdId: string, balances: Parameters<typeof paymentPlan>[0]): ReturnType<typeof paymentPlan> {
  try {
    return paymentPlan(balances);
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error;
    logger.error({ householdId, err: error }, "el libro mayor de Gastos no cuadra");
    throw new LedgerInconsistentError("El libro mayor del hogar no cuadra");
  }
}
