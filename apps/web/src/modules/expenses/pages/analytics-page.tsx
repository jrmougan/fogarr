import { Link } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { useAnalyticsSummary, useTopProducts } from "@fogarr/module-expenses/client/use-analytics";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import type { HouseholdView } from "@/core/household";
import { Button, Card } from "@/ui";
import { BalanceLine, MonthlyBars, ShareBar } from "../components/charts";
import { ExpensesTabs } from "../components/expenses-tabs";
import { useMoney } from "../components/use-money";

/** Nombre de un mes `YYYY-MM` en el idioma de la interfaz. */
function useMonthNames() {
  const locale = useLocale();
  const format = (value: string, month: "short" | "long", year: boolean) => {
    const [yearNumber, monthNumber] = value.split("-").map(Number);
    return new Intl.DateTimeFormat(locale, { month, ...(year ? { year: "numeric" } : {}), timeZone: "UTC" }).format(new Date(Date.UTC(yearNumber ?? 1970, (monthNumber ?? 1) - 1, 1)));
  };
  return { short: (value: string) => format(value, "short", false), long: (value: string) => format(value, "long", true) };
}

function Stat({ label, value, hint, testId }: { label: string; value: string; hint?: string | undefined; testId: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid={testId}>
      <span className="text-sm text-muted">{label}</span>
      <span className="truncate text-xl font-semibold tabular-nums" data-testid={`${testId}-value`}>
        {value}
      </span>
      {hint ? <span className="truncate text-xs text-muted">{hint}</span> : null}
    </div>
  );
}

const cell = "px-2 py-1 text-right tabular-nums";
const head = "px-2 py-1 text-right font-medium";

/**
 * Analítica (RF-GAS-55): solo lectura, agregada en el servidor. Gasto mensual de los últimos
 * 6 meses (total y mi parte), desglose por categoría, evolución de mi saldo, tarjetas del mes,
 * los 5 gastos más grandes y los productos más comprados. Cada gráfico tiene su tabla.
 */
export function AnalyticsPage({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const { money, date, locale } = useMoney();
  const months = useMonthNames();
  const summary = useAnalyticsSummary(household.id);
  const products = useTopProducts(household.id);
  const categories = useCategories(household.id);
  const data = summary.data;
  const byId = new Map((categories.data?.items ?? []).map((category) => [category.id, category]));
  const categoryName = (id: string | null) => (id ? (byId.get(id)?.name ?? t("expenses.analytics.unknownCategory")) : t("expenses.analytics.cards.none"));

  return (
    <div className="flex flex-col gap-4" data-testid="expenses-analytics">
      <h1 className="text-xl font-bold">{t("expenses.analytics.title")}</h1>
      <ExpensesTabs household={household} />
      {summary.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {summary.isError ? (
        <Card>
          <p role="alert" className="text-sm text-danger">
            {t("expenses.analytics.loadError")}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void summary.refetch()}>
            {t("common.retry")}
          </Button>
        </Card>
      ) : null}
      {data
        ? (() => {
            const currency = data.currency;
            const amount = (cents: number) => money(cents, currency);
            // Solo para rotular el eje: importes redondeados y compactos («1,5 mil €»).
            const compact = new Intl.NumberFormat(locale, { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 });
            const axis = (cents: number) => compact.format(cents / 100);
            const largest = Math.max(1, ...data.categories.map((row) => row.totalCents));
            return (
              <>
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="analytics-cards">
                  <Stat testId="stat-month-total" label={t("expenses.analytics.cards.monthTotal")} value={amount(data.month.totalCents)} hint={t("expenses.analytics.cards.myShare", { amount: amount(data.month.shareCents) })} />
                  <Stat testId="stat-average" label={t("expenses.analytics.cards.monthlyAverage")} value={amount(data.monthlyAverageCents)} hint={t("expenses.analytics.cards.averageHint", { count: data.months.length })} />
                  <Stat testId="stat-top-category" label={t("expenses.analytics.cards.topCategory")} value={categoryName(data.month.topCategoryId)} />
                  <Stat testId="stat-count" label={t("expenses.analytics.cards.count")} value={String(data.month.count)} />
                </div>

                <Card title={t("expenses.analytics.monthly")}>
                  <ul className="flex flex-wrap gap-4 text-sm" aria-hidden="true">
                    <li className="flex items-center gap-2">
                      <span className="inline-block size-3 rounded-sm bg-chart-1" />
                      {t("expenses.analytics.total")}
                    </li>
                    <li className="flex items-center gap-2">
                      <span className="inline-block size-3 rounded-sm bg-chart-2" />
                      {t("expenses.analytics.mine")}
                    </li>
                  </ul>
                  <MonthlyBars
                    months={data.months.map((row) => ({ key: row.month, label: months.short(row.month), name: months.long(row.month), totalCents: row.totalCents, shareCents: row.shareCents }))}
                    alt={t("expenses.analytics.monthlyAlt", { count: data.months.length })}
                    totalLabel={t("expenses.analytics.total")}
                    mineLabel={t("expenses.analytics.mine")}
                    formatAxis={axis}
                    formatValue={amount}
                  />
                  <details className="text-sm" data-testid="analytics-monthly-details">
                    <summary className="min-h-11 cursor-pointer content-center text-primary">{t("expenses.analytics.asTable")}</summary>
                    <div className="overflow-x-auto">
                      <table className="w-full" data-testid="analytics-monthly-table">
                        <caption className="sr-only">{t("expenses.analytics.monthly")}</caption>
                        <thead>
                          <tr className="border-b border-border">
                            <th scope="col" className="px-2 py-1 text-left font-medium">
                              {t("expenses.analytics.month")}
                            </th>
                            <th scope="col" className={head}>
                              {t("expenses.analytics.total")}
                            </th>
                            <th scope="col" className={head}>
                              {t("expenses.analytics.mine")}
                            </th>
                            <th scope="col" className={head}>
                              {t("expenses.analytics.expenses")}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.months.map((row) => (
                            <tr key={row.month} data-month={row.month} className="border-b border-border last:border-0">
                              <th scope="row" className="px-2 py-1 text-left font-normal first-letter:uppercase">
                                {months.long(row.month)}
                              </th>
                              <td className={cell} data-testid="month-total">
                                {amount(row.totalCents)}
                              </td>
                              <td className={cell} data-testid="month-share">
                                {amount(row.shareCents)}
                              </td>
                              <td className={cell}>{row.count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                </Card>

                <Card title={t("expenses.analytics.categories")}>
                  <p className="text-sm text-muted">{t("expenses.analytics.categoriesHint", { count: data.months.length })}</p>
                  {data.categories.length === 0 ? (
                    <p className="text-sm text-muted" data-testid="analytics-empty">
                      {t("expenses.analytics.empty")}
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-3" data-testid="analytics-categories">
                      {data.categories.map((row) => {
                        const category = byId.get(row.categoryId);
                        return (
                          <li key={row.categoryId} className="flex flex-col gap-1" data-category={category?.name ?? row.categoryId}>
                            <div className="flex items-baseline justify-between gap-3 text-sm">
                              <span className="min-w-0 truncate">
                                <span aria-hidden="true">{category?.emoji ?? "📦"} </span>
                                {categoryName(row.categoryId)}
                              </span>
                              <span className="whitespace-nowrap tabular-nums">
                                <span className="font-medium" data-testid="category-total">
                                  {amount(row.totalCents)}
                                </span>
                                <span className="text-muted"> · {t("expenses.analytics.cards.myShare", { amount: amount(row.shareCents) })}</span>
                              </span>
                            </div>
                            <ShareBar ratio={row.totalCents / largest} />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Card>

                {data.balance.length > 0 ? (
                  <Card title={t("expenses.analytics.balance")}>
                    <BalanceLine
                      points={data.balance.map((row) => ({ key: row.month, label: months.short(row.month), name: months.long(row.month), balanceCents: row.balanceCents }))}
                      alt={t("expenses.analytics.balanceAlt", { count: data.balance.length })}
                      formatAxis={axis}
                      formatValue={amount}
                    />
                    <details className="text-sm">
                      <summary className="min-h-11 cursor-pointer content-center text-primary">{t("expenses.analytics.asTable")}</summary>
                      <table className="w-full" data-testid="analytics-balance-table">
                        <caption className="sr-only">{t("expenses.analytics.balance")}</caption>
                        <thead>
                          <tr className="border-b border-border">
                            <th scope="col" className="px-2 py-1 text-left font-medium">
                              {t("expenses.analytics.month")}
                            </th>
                            <th scope="col" className={head}>
                              {t("expenses.analytics.balanceCol")}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.balance.map((row) => (
                            <tr key={row.month} data-month={row.month} className="border-b border-border last:border-0">
                              <th scope="row" className="px-2 py-1 text-left font-normal first-letter:uppercase">
                                {months.long(row.month)}
                              </th>
                              <td className={cell}>{amount(row.balanceCents)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </details>
                  </Card>
                ) : null}

                <Card title={t("expenses.analytics.topExpenses")}>
                  {data.topExpenses.length === 0 ? (
                    <p className="text-sm text-muted">{t("expenses.analytics.empty")}</p>
                  ) : (
                    <ol className="flex flex-col gap-2" data-testid="analytics-top-expenses">
                      {data.topExpenses.map((expense) => (
                        <li key={expense.id}>
                          <Link to="/h/$householdId/expenses/$expenseId" params={{ householdId: household.id, expenseId: expense.id }} className="flex min-h-11 items-center justify-between gap-3 text-sm hover:underline">
                            <span className="min-w-0 truncate">
                              {expense.description}{" "}
                              <span className="text-muted">
                                · {date(expense.date)} · {categoryName(expense.categoryId)}
                              </span>
                            </span>
                            <span className="font-medium tabular-nums">{amount(expense.amountCents)}</span>
                          </Link>
                        </li>
                      ))}
                    </ol>
                  )}
                </Card>
              </>
            );
          })()
        : null}

      <Card title={t("expenses.analytics.topProducts")}>
        <p className="text-sm text-muted">{t("expenses.analytics.topProductsHint")}</p>
        {products.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {products.isError ? (
          <>
            <p role="alert" className="text-sm text-danger">
              {t("expenses.analytics.loadError")}
            </p>
            <Button variant="secondary" className="self-start" onClick={() => void products.refetch()}>
              {t("common.retry")}
            </Button>
          </>
        ) : null}
        {products.data && products.data.items.length === 0 ? (
          <p className="text-sm text-muted" data-testid="analytics-products-empty">
            {t("expenses.analytics.topProductsEmpty")}
          </p>
        ) : null}
        {products.data && products.data.items.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="analytics-products">
              <thead>
                <tr className="border-b border-border">
                  <th scope="col" className="px-2 py-1 text-left font-medium">
                    {t("expenses.analytics.product")}
                  </th>
                  <th scope="col" className={head}>
                    {t("expenses.analytics.productTotal")}
                  </th>
                  <th scope="col" className={head}>
                    {t("expenses.analytics.units")}
                  </th>
                  <th scope="col" className={head}>
                    {t("expenses.analytics.averagePrice")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {products.data.items.map((product) => (
                  <tr key={product.description} className="border-b border-border last:border-0">
                    <th scope="row" className="px-2 py-1 text-left font-normal">
                      {product.description}
                    </th>
                    <td className={cell}>{money(product.totalCents, products.data.currency)}</td>
                    <td className={cell}>{product.quantity.replace(".", new Intl.NumberFormat(locale).format(1.1).replace(/\d/g, "") || ",")}</td>
                    <td className={cell}>{money(product.averagePriceCents, products.data.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
