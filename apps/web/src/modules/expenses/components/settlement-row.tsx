import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { Settlement } from "@fogarr/module-expenses/domain/types";
import { cn } from "@/ui";
import { useMoney } from "./use-money";

const KNOWN_STATUSES = ["PENDING", "CONFIRMED", "REJECTED", "CANCELLED", "VOIDED"];
const KNOWN_METHODS = ["CASH", "BIZUM", "TRANSFER", "OTHER"];

/** Estado y método traducidos; un valor que esta versión no conoce se dice tal cual (enumerados abiertos). */
export function useSettlementLabels() {
  const t = useTranslations();
  return {
    /** Un pago propuesto al saldar cuentas no espera una confirmación, sino el dinero (RF-GAS-42). */
    status: (status: string, origin?: string) => (origin === "CLOSING" && status === "PENDING" ? t("expenses.settlements.closingStatus") : KNOWN_STATUSES.includes(status) ? t(`expenses.status.${status}`) : t("expenses.status.unknown")),
    method: (method: string) => (KNOWN_METHODS.includes(method) ? t(`expenses.method.${method}`) : t("expenses.status.unknown")),
  };
}

/** ¿Es un pago que propuso fogarr al saldar cuentas y nadie ha hecho todavía (RF-GAS-42)? */
export function isProposed(settlement: Pick<Settlement, "status" | "origin">): boolean {
  return settlement.status === "PENDING" && settlement.origin === "CLOSING";
}

/**
 * Frase de un pago desde el punto de vista de quien mira: «Ana dice que te ha pagado», «Pagaste a Luis»…
 * De uno propuesto al saldar cuentas nadie ha dicho que lo haya pagado: se dice lo que se debe.
 */
export function useSettlementSentence(meId: string, name: (memberId: string) => string) {
  const t = useTranslations();
  const { money } = useMoney();
  return (settlement: Pick<Settlement, "fromMemberId" | "toMemberId" | "status" | "origin" | "amountCents" | "currency">) => {
    const pending = settlement.status === "PENDING";
    const params = { from: name(settlement.fromMemberId), to: name(settlement.toMemberId), amount: money(settlement.amountCents, settlement.currency) };
    if (isProposed(settlement)) return t(`expenses.settlements.sentence.${settlement.toMemberId === meId ? "closingToMe" : settlement.fromMemberId === meId ? "closingFromMe" : "closing"}`, params);
    if (settlement.toMemberId === meId) return t(pending ? "expenses.settlements.sentence.pendingToMe" : "expenses.settlements.sentence.toMe", params);
    if (settlement.fromMemberId === meId) return t(pending ? "expenses.settlements.sentence.pendingFromMe" : "expenses.settlements.sentence.fromMe", params);
    return t(pending ? "expenses.settlements.sentence.pending" : "expenses.settlements.sentence.other", params);
  };
}

/** Qué falta para cerrar un pago propuesto al saldar cuentas; de los demás no hay nada que explicar. */
export function ProposedHint({ settlement, meId, name }: { settlement: Settlement; meId: string; name: (memberId: string) => string }) {
  const t = useTranslations();
  if (!isProposed(settlement)) return null;
  const who = settlement.toMemberId === meId ? "toMe" : settlement.fromMemberId === meId ? "fromMe" : "other";
  return (
    <p className="text-sm text-muted" data-testid="settlement-proposed-hint">
      {t(`expenses.settlements.closingHint.${who}`, { to: name(settlement.toMemberId) })}
    </p>
  );
}

/** Fila de un pago: frase, fecha, método y estado, con enlace al detalle; debajo, lo que se le pase (acciones). */
export function SettlementRow({ householdId, settlement, sentence, children }: { householdId: string; settlement: Settlement; sentence: string; children?: ReactNode }) {
  const t = useTranslations();
  const { money, date } = useMoney();
  const labels = useSettlementLabels();
  const dimmed = settlement.status === "REJECTED" || settlement.status === "CANCELLED" || settlement.status === "VOIDED";
  return (
    <li className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3" data-settlement={settlement.id} data-status={settlement.status}>
      <Link
        to="/h/$householdId/expenses/settlements/$settlementId"
        params={{ householdId, settlementId: settlement.id }}
        className="flex min-h-11 items-center gap-3 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <span aria-hidden="true" className="text-xl">
          🤝
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{sentence}</span>
          <span className="truncate text-sm text-muted">
            {/* De un pago propuesto nadie ha elegido el método todavía. */}
            {date(settlement.date)} · {isProposed(settlement) ? t("expenses.settlements.closing") : labels.method(settlement.method)} · <span data-testid="settlement-status">{labels.status(settlement.status, settlement.origin)}</span>
            {settlement.expense ? ` · ${t("expenses.settlements.forExpense", { description: settlement.expense.description })}` : null}
          </span>
        </span>
        <span className={cn("font-semibold tabular-nums", dimmed ? "text-muted line-through" : "")}>{money(settlement.amountCents, settlement.currency)}</span>
      </Link>
      {children}
    </li>
  );
}
