import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useExpenses } from "@fogarr/module-expenses/client/use-expenses";
import { WidgetError, WidgetLoading } from "@/core/components";
import type { WidgetProps } from "@/core/household";
import { Card } from "@/ui";
import { useMoney } from "../components/use-money";

/** Gastos que enseña el widget. */
export const RECENT_WIDGET_EXPENSES = 10;

/**
 * Widget «Recientes» (RF-GAS-56): los diez últimos gastos, con enlace a cada uno. Es una
 * cronología simple (CA1); los pagos pendientes están al lado, en «Pagos por confirmar».
 */
export function RecentExpensesWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const { money, date } = useMoney();
  const expenses = useExpenses(householdId, { limit: RECENT_WIDGET_EXPENSES });
  if (expenses.isPending) return <WidgetLoading title={title} />;
  if (expenses.isError) return <WidgetError title={title} onRetry={() => void expenses.refetch()} />;
  const items = expenses.data.items.slice(0, RECENT_WIDGET_EXPENSES);

  return (
    <Card title={title}>
      {items.length === 0 ? (
        <p className="text-sm text-muted" data-testid="widget-recent-empty">
          {t("expenses.home.empty")}
        </p>
      ) : (
        <ul className="flex flex-col" data-testid="widget-recent">
          {items.map((expense) => (
            <li key={expense.id}>
              <Link to="/h/$householdId/expenses/$expenseId" params={{ householdId, expenseId: expense.id }} className="flex min-h-11 items-center justify-between gap-3 text-sm hover:underline">
                <span className="min-w-0 truncate">
                  {expense.description} <span className="text-muted">· {date(expense.date)}</span>
                </span>
                <span className="font-medium tabular-nums">{money(expense.amountCents, expense.currency)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Link to="/h/$householdId/expenses" params={{ householdId }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
        {t("expenses.widgets.seeAll")}
      </Link>
    </Card>
  );
}
