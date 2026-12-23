import { useState } from "react";
import { useTranslations } from "use-intl";
import type { Supply } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button } from "@/ui";
import { PurchaseHistory } from "./purchase-history";
import { RestockAction } from "./restock";
import { Badge, ContactLine, mayDo, useCurrency, useEnumLabel, useFormat } from "./shared";
import { useSupplyText } from "./supply-text";

/** Un suministro con lo que se hace con él. `highlighted`: el del enlace, con sus compras a la vista. */
export function SupplyCard({ household, supply, highlighted = false, onEdit, onPurchase }: { household: HouseholdView; supply: Supply; highlighted?: boolean; onEdit(): void; onPurchase(): void }) {
  const t = useTranslations();
  const label = useEnumLabel();
  const { money, date } = useFormat(household);
  const currency = useCurrency(household.id);
  const text = useSupplyText(household);
  const [history, setHistory] = useState(highlighted);
  const usage = text.usage(supply);
  return (
    <li className={`flex flex-col gap-2 rounded-card border bg-surface p-3 ${highlighted ? "border-primary" : "border-border"}`} data-testid="supply" data-supply={supply.name} data-highlighted={highlighted}>
      <div>
        <h2 className="flex flex-wrap items-center gap-2 font-medium">
          <span className="min-w-0 break-words">{[supply.name, supply.brand].filter(Boolean).join(" · ")}</span>
          {supply.isActive ? null : <Badge>{t("pets.supplies.inactive")}</Badge>}
          {text.isDue(supply) ? (
            <Badge tone="danger" data-testid="supply-due">
              {t("pets.supplies.due")}
            </Badge>
          ) : null}
        </h2>
        <p className="text-sm text-muted">{[label("supplyCategory", supply.category), text.owner(supply)].join(" · ")}</p>
      </div>
      <p className="text-sm font-medium" data-testid="supply-run-out">
        {text.runOut(supply)}
      </p>
      {usage ? <p className="text-sm text-muted">{usage}</p> : null}
      {supply.lastPurchasedOn ? <p className="text-sm text-muted">{t("pets.supplies.lastPurchase", { date: date(supply.lastPurchasedOn) })}</p> : null}
      {supply.usualPriceCents !== null && currency ? <p className="text-sm text-muted">{t("pets.supplies.usualPriceIs", { price: money(supply.usualPriceCents, currency) })}</p> : null}
      {supply.shopContact ? (
        <p className="text-sm">
          <ContactLine household={household} contact={supply.shopContact} />
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {supply.isActive && mayDo(household, "pets.supply.recordPurchase") ? (
          <Button onClick={onPurchase} data-testid="supply-purchase">
            {t("pets.supplies.bought")}
          </Button>
        ) : null}
        <RestockAction household={household} supply={supply} />
        {supply.canUpdate ? (
          <Button variant="secondary" onClick={onEdit} data-testid="supply-edit">
            {t("pets.common.edit")}
          </Button>
        ) : null}
        <Button variant="ghost" aria-expanded={history} onClick={() => setHistory((value) => !value)} data-testid="supply-history">
          {t(history ? "pets.supplies.hideHistory" : "pets.supplies.showHistory")}
        </Button>
      </div>
      {history ? <PurchaseHistory household={household} supply={supply} /> : null}
    </li>
  );
}
