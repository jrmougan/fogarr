import { DEFAULT_LOCALE, isLocale } from "@fogarr/core/i18n";
import { NotFoundError } from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { formatMoney } from "@fogarr/core/lib/money";
import type { TenantDb } from "@/core/db";
import { emitFrom } from "@/core/events";
import { logger, type EventDelivery, type EventHandler } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { loadBalances } from "./balances.service";
import { readSettings } from "./settings.service";
import { settlementRef } from "./settlement-notices";
import { defaultMethod } from "./settlements.service";

// Cerrar para liquidar (docs/spec/02-gastos.md, RF-GAS-42): al pasar el hogar a «Saldando cuentas»,
// fogarr propone los pagos del plan COMPLETO. Nacen `PENDING` con `origin = CLOSING`: nadie ha dicho que
// haya pagado y no mueven ningún saldo hasta que los confirma quien cobra.

interface ClosingSource {
  householdId: string;
  db: TenantDb;
  now: Date;
}

/**
 * Crea las propuestas que falten y devuelve cuántas. No hace nada si el hogar ya no está `SETTLING`.
 *
 * Bloquea la fila del hogar en exclusiva: toda escritura de gastos y pagos la pide al menos `FOR KEY
 * SHARE` (por su clave foránea), así que saldos y pendientes no cambian mientras se calcula el plan, y dos
 * entregas van de una en una. Lo ya pendiente se descuenta: repetirlo no propone nada nuevo.
 *
 * `closedAt` es cuándo se cerró. Si ya hay propuestas de ese cierre no crea más, aunque desde entonces
 * alguien haya rechazado o cancelado alguna: ni una entrega repetida ni reactivar el módulo deben resucitarla.
 * Sin `closedAt` (al reactivar el módulo) no hay de dónde leer cuándo se cerró: basta con que exista una
 * propuesta de cualquier cierre para no crear ninguna. En un segundo cierre hecho con Gastos desactivado no se
 * propone nada; el plan sigue a la vista en los saldos y cada pago se registra a mano.
 */
export async function proposeClosingPayments(source: ClosingSource, closedAt?: Date): Promise<number> {
  return source.db.transaction(async (tx) => {
    const household = await tx.selectFrom("core_household").select(["name", "status", "currency", "locale", "timezone", "removalDueAt"]).forUpdate().executeTakeFirst();
    // Cerrado para borrarse mientras se entregaba (RF-NUC-28): falla y se reintenta; el bus lo guarda por si se recupera.
    if (household && household.removalDueAt !== null) throw new NotFoundError("Hogar no encontrado");
    if (household?.status !== "SETTLING") return 0;
    let earlier = tx.selectFrom("expenses_settlement").select("id").where("origin", "=", "CLOSING");
    if (closedAt) earlier = earlier.where("createdAt", ">=", closedAt);
    if (await earlier.limit(1).executeTakeFirst()) return 0;

    // El mismo plan que enseña la pantalla de saldos: descuenta lo pendiente y pone lo de cada menor en sus tutores.
    const { plan } = await loadBalances(tx);
    if (plan.length === 0) return 0;
    const method = defaultMethod((await readSettings({ db: tx })).settlementMethods);
    // Nunca anterior al cierre, aunque los relojes de dos procesos difieran: lo mira la comprobación de arriba.
    const now = closedAt && closedAt > source.now ? closedAt : source.now;
    const locale = isLocale(household.locale) ? household.locale : DEFAULT_LOCALE;
    for (const payment of plan) {
      const id = createId();
      await tx
        .insertInto("expenses_settlement")
        .values({
          id,
          ...payment,
          currency: household.currency,
          date: todayIn(household.timezone, now),
          method,
          status: "PENDING",
          origin: "CLOSING",
          // No lo ha registrado nadie. Poner a quien cerró le daría, para siempre, poder cambiar y cancelar
          // los pagos de otros, también cuando dejara de ser administrador.
          createdByMemberId: null,
          createdAt: now,
          updatedAt: now,
        })
        .execute();
      const { fromMemberId, toMemberId } = payment;
      await emitFrom(
        { householdId: source.householdId, db: tx, actor: { kind: "system", memberId: null }, now },
        "expenses.settlement.requested",
        { settlementId: id, ...payment },
        { ref: settlementRef(id), summaryKey: "expenses.activity.settlement.proposed", summaryParams: { from: { member: fromMemberId }, to: { member: toMemberId } } },
      );
      // A quien debe, también si es quien ha cerrado (CA3). Sin cuenta o fuera del hogar, nadie lo recibe.
      await notifyFrom(
        { householdId: source.householdId, db: tx, actorMemberId: null, now },
        {
          type: "expenses.settlement.proposed",
          recipients: [fromMemberId],
          titleKey: "expenses.notifications.settlementProposed.title",
          bodyKey: "expenses.notifications.settlementProposed.body",
          params: { amount: formatMoney(payment.amountCents, household.currency, locale), name: { member: toMemberId }, household: household.name },
          ref: settlementRef(id),
          dedupeKey: `expenses.settlement:${id}:proposed`,
        },
      );
    }
    return plan.length;
  });
}

/** Suscriptor de `core.household.statusChanged` (`manifest.consumes`, modo `job`: con reintentos). */
export const onHouseholdStatusChanged: EventHandler = async (delivery: EventDelivery) => {
  if ((delivery.payload as { to?: unknown } | null)?.to !== "SETTLING") return;
  const proposed = await proposeClosingPayments(delivery, delivery.occurredAt);
  if (proposed > 0) logger.info({ event: "core.household.statusChanged", householdId: delivery.householdId, proposed }, "pagos propuestos al saldar cuentas");
};
