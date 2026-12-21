import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useWarranty } from "@fogarr/module-maintenance/client/use-assets";
import type { HouseholdView } from "@/core/household";
import { ChildPage } from "../components/page";
import { Loaded } from "../components/shared";

/** `/go/warranty/{warrantyId}`: destino del aviso de vencimiento; lleva a la ficha de su elemento (apartado 8.1). */
export function WarrantyRedirectPage({ household, warrantyId, onAsset }: { household: HouseholdView; warrantyId: string; onAsset(assetId: string): void }) {
  const t = useTranslations();
  const warranty = useWarranty(household.id, warrantyId);
  const assetId = warranty.data?.assetId;
  useEffect(() => {
    if (assetId) onAsset(assetId);
    // `onAsset` navega: solo cuenta que haya llegado el elemento.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [assetId]);
  return (
    <ChildPage household={household} parent="assets" testId="warranty-redirect">
      <Loaded query={warranty} notFound={t("maintenance.warranties.missing")}>
        {() => <p className="text-sm text-muted">{t("common.loading")}</p>}
      </Loaded>
    </ChildPage>
  );
}
