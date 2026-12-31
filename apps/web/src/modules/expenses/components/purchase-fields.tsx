import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { PURCHASE_FIELDS, PURCHASE_MAX, type Purchase, type PurchaseDraft } from "@fogarr/module-expenses/domain/purchase";
import { TextField } from "@/ui";

const SECTION = "rounded-card border border-border bg-surface";
const SUMMARY = "flex min-h-11 cursor-pointer items-center px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-primary";

/** «Datos de la compra» del formulario, plegados: comercio, dirección, NIF, número de ticket y hora (RF-GAS-01 CA8). */
export function PurchaseFields({ value, onChange }: { value: PurchaseDraft; onChange(value: PurchaseDraft): void }) {
  const t = useTranslations();
  return (
    <details className={SECTION} data-testid="expense-purchase-fields">
      <summary className={SUMMARY}>{t("expenses.purchase.title")}</summary>
      <div className="flex flex-col gap-3 px-4 pt-1 pb-4">
        {PURCHASE_FIELDS.map((field) => (
          <TextField
            key={field}
            label={t(`expenses.purchase.${field}`)}
            value={value[field]}
            onChange={(event) => onChange({ ...value, [field]: event.target.value })}
            autoComplete="off"
            {...(field === "purchaseTime" ? { type: "time" } : { maxLength: PURCHASE_MAX[field] })}
          />
        ))}
      </div>
    </details>
  );
}

/** Los mismos datos en el detalle (RF-GAS-06 CA4): solo los que hay. */
export function PurchaseDetails({ purchase }: { purchase: Purchase }) {
  const t = useTranslations();
  return (
    <details className={SECTION} data-testid="expense-purchase">
      <summary className={SUMMARY}>{t("expenses.purchase.title")}</summary>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 px-4 pt-1 pb-4 text-sm">
        {PURCHASE_FIELDS.filter((field) => purchase[field]).map((field) => (
          <div key={field} className="contents">
            <dt className="text-muted">{t(`expenses.purchase.${field}`)}</dt>
            <dd className="min-w-0 break-words">{purchase[field]}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** Otro gasto del hogar parece el mismo ticket (RF-GAS-01 CA9): se dice y se enlaza; no impide nada. */
export function DuplicateNotice({ householdId, expenseId }: { householdId: string; expenseId: string }) {
  const t = useTranslations();
  return (
    <div role="note" className="flex flex-col gap-1 rounded-card border border-primary p-3 text-sm" data-testid="expense-duplicate">
      <p>{t("expenses.purchase.duplicate")}</p>
      <Link to="/h/$householdId/expenses/$expenseId" params={{ householdId, expenseId }} className="flex min-h-11 items-center self-start font-medium text-primary hover:underline">
        {t("expenses.purchase.duplicateLink")}
      </Link>
    </div>
  );
}
