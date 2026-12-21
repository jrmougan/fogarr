import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useBill } from "@fogarr/module-maintenance/client/use-contracts";
import type { HouseholdView } from "@/core/household";
import { ChildPage } from "../components/page";
import { Loaded } from "../components/shared";

/** `/go/contractBill/{billId}`: un recibo no tiene pantalla propia (se llega desde su gasto); lleva a la ficha de su contrato. */
export function BillRedirectPage({ household, billId, onContract }: { household: HouseholdView; billId: string; onContract(contractId: string): void }) {
  const t = useTranslations();
  const bill = useBill(household.id, billId);
  const contractId = bill.data?.contractId;
  useEffect(() => {
    if (contractId) onContract(contractId);
    // `onContract` navega: solo cuenta que haya llegado el contrato.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [contractId]);
  return (
    <ChildPage household={household} parent="contracts" testId="bill-redirect">
      <Loaded query={bill} notFound={t("maintenance.bills.missing")}>
        {() => <p className="text-sm text-muted">{t("common.loading")}</p>}
      </Loaded>
    </ChildPage>
  );
}
