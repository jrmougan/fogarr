import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { TaxPayment } from "@fogarr/module-vehicles/domain/types";
import { Badge, useCurrency, useFormat, useVehiclesConfig } from "./shared";

/** «Impuesto de circulación (IVTM)», según el país. */
export function useTaxName(householdId: string): string {
  const t = useTranslations();
  return t(`vehicles.profile.${useVehiclesConfig(householdId).profile.key}.taxName`);
}

/** Pagado, pendiente o fuera de plazo, siempre con texto. */
export function TaxStatusBadge({ tax, today }: { tax: Pick<TaxPayment, "paidOn" | "dueDate">; today: string }) {
  const t = useTranslations();
  const status = tax.paidOn !== null ? "paid" : tax.dueDate !== null && tax.dueDate < today ? "late" : "pending";
  return (
    <Badge tone={status === "late" ? "danger" : status === "pending" ? "primary" : "muted"} data-testid="tax-status">
      {t(`vehicles.taxes.status.${status}`)}
    </Badge>
  );
}

/** El impuesto de un año en su lista (RF-VEH-25). */
export function TaxRow({ householdId, tax, today }: { householdId: string; tax: TaxPayment; today: string }) {
  const t = useTranslations();
  const currency = useCurrency(householdId);
  const { date, money } = useFormat();
  const details = [tax.paidOn ? t("vehicles.taxes.paidOn", { date: date(tax.paidOn) }) : tax.dueDate ? t("vehicles.taxes.until", { date: date(tax.dueDate) }) : t("vehicles.taxes.noDueDate"), tax.municipality].filter(Boolean);
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="tax-item" data-year={tax.year}>
      <p className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/h/$householdId/vehicles/$vehicleId/taxes/$taxPaymentId" params={{ householdId, vehicleId: tax.vehicleId, taxPaymentId: tax.id }} className="font-medium hover:underline">
          {tax.year}
        </Link>
        <TaxStatusBadge tax={tax} today={today} />
      </p>
      <p className="flex flex-wrap justify-between gap-2 text-sm text-muted">
        <span className="min-w-0 break-words">{details.join(" · ")}</span>
        {tax.amountCents !== null && currency ? <span className="tabular-nums">{tax.isAmountEstimated ? t("vehicles.taxes.estimated", { amount: money(tax.amountCents, currency) }) : money(tax.amountCents, currency)}</span> : null}
      </p>
    </li>
  );
}
