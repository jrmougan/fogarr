import { useState } from "react";
import { useTranslations } from "use-intl";
import { useRemoveSupplyPurchase, useSupplyPurchase, useSupplyPurchases } from "@fogarr/module-pets/client/use-supplies";
import type { Supply, SupplyPurchase } from "@fogarr/module-pets/domain/types";
import { AttachmentGallery, CostBadge, documentsLostWith } from "@/core/components";
import { can, type HouseholdView } from "@/core/household";
import { RemoveRecord } from "./cost";
import { Loaded, PagedList, useFormat } from "./shared";

function PurchaseDetail({ household, purchaseId }: { household: HouseholdView; purchaseId: string }) {
  const t = useTranslations();
  const purchase = useSupplyPurchase(household.id, purchaseId);
  const remove = useRemoveSupplyPurchase();
  return (
    <Loaded query={purchase} notFound={t("pets.common.recordMissing")}>
      {(data) => (
        <div className="flex flex-col gap-3 pb-3" data-testid="purchase-detail">
          {data.notes ? <p className="text-sm break-words whitespace-pre-line">{data.notes}</p> : null}
          {data.cost ? <CostBadge householdId={household.id} cost={data.cost} /> : null}
          {data.receiptAttachmentIds.length > 0 && can(household, "pets.cost.read") ? <AttachmentGallery household={household} entity={{ refModule: "pets", refType: "supplyPurchase", refId: data.id }} attachmentRole="receipt" removable={false} /> : null}
          {data.canDelete ? (
            <RemoveRecord
              title={t("pets.supplies.removePurchaseTitle")}
              description={t("pets.supplies.removePurchaseHint")}
              linked={data.cost?.status === "LINKED"}
              documentCount={data.documentCount}
              expenseDocumentCount={documentsLostWith(data.cost)}
              pending={remove.isPending}
              error={remove.error}
              onRemove={(options) => remove.mutate({ householdId: household.id, purchaseId: data.id, ...options })}
            />
          ) : null}
        </div>
      )}
    </Loaded>
  );
}

function PurchaseRow({ household, purchase }: { household: HouseholdView; purchase: SupplyPurchase }) {
  const t = useTranslations();
  const { date } = useFormat(household);
  const [open, setOpen] = useState(false);
  return (
    <li className="border-t border-border first:border-t-0" data-testid="purchase-row">
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-sm hover:underline focus-visible:outline-2 focus-visible:outline-primary">
        <span>
          {date(purchase.purchasedOn)} · {t("pets.supplies.packagesCount", { count: purchase.packages })}
        </span>
        <span className="text-primary">{t(open ? "pets.supplies.hide" : "pets.supplies.see")}</span>
      </button>
      {open ? <PurchaseDetail household={household} purchaseId={purchase.id} /> : null}
    </li>
  );
}

/** Compras de un suministro, la última primero (RF-MAS-92). */
export function PurchaseHistory({ household, supply }: { household: HouseholdView; supply: Supply }) {
  const t = useTranslations();
  const purchases = useSupplyPurchases(household.id, supply.id);
  const items = (purchases.data?.pages ?? []).flatMap((page) => page.items);
  return (
    <section className="flex flex-col gap-2 border-t border-border pt-3" data-testid="purchase-history">
      <h3 className="text-sm font-medium">{t("pets.supplies.history")}</h3>
      <PagedList query={purchases} isEmpty={items.length === 0} empty={<p className="text-sm text-muted">{t("pets.supplies.noPurchases")}</p>}>
        <ul>
          {items.map((purchase) => (
            <PurchaseRow key={purchase.id} household={household} purchase={purchase} />
          ))}
        </ul>
      </PagedList>
    </section>
  );
}
