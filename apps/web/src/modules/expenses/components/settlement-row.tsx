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
    status: (status: string) => (KNOWN_STATUSES.includes(status) ? t(`expenses.status.${status}`) : t("expenses.status.unknown")),
    method: (method: string) => (KNOWN_METHODS.includes(method) ? t(`expenses.method.${method}`) : t("expenses.status.unknown")),
  };
}

/** Frase de un pago desde el punto de vista de quien mira: «Ana dice que te ha pagado», «Pagaste a Luis»… */
export function useSettlementSentence(meId: string, name: (memberId: string) => string) {
  const t = useTranslations();
  return (settlement: Pick<Settlement, "fromMemberId" | "toMemberId" | "status">) => {
    const pending = settlement.status === "PENDING";
    const params = { from: name(settlement.fromMemberId), to: name(settlement.toMemberId) };
    if (settlement.toMemberId === meId) return t(pending ? "expenses.settlements.sentence.pendingToMe" : "expenses.settlements.sentence.toMe", params);
    if (settlement.fromMemberId === meId) return t(pending ? "expenses.settlements.sentence.pendingFromMe" : "expenses.settlements.sentence.fromMe", params);
    return t(pending ? "expenses.settlements.sentence.pending" : "expenses.settlements.sentence.other", params);
  };
}

/** Fila de un pago: frase, fecha, método y estado, con enlace al detalle; debajo, lo que se le pase (acciones). */
export function SettlementRow({ householdId, settlement, sentence, children }: { householdId: string; settlement: Settlement; sentence: string; children?: ReactNode }) {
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
            {date(settlement.date)} · {labels.method(settlement.method)} · <span data-testid="settlement-status">{labels.status(settlement.status)}</span>
          </span>
        </span>
        <span className={cn("font-semibold tabular-nums", dimmed ? "text-muted line-through" : "")}>{money(settlement.amountCents, settlement.currency)}</span>
      </Link>
      {children}
    </li>
  );
}
