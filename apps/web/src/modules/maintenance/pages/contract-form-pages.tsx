import { useTranslations } from "use-intl";
import { useContract } from "@fogarr/module-maintenance/client/use-contracts";
import { useProperties } from "@fogarr/module-maintenance/client/use-properties";
import type { HouseholdView } from "@/core/household";
import { Card } from "@/ui";
import { ContractForm } from "../components/contract-form";
import { ChildPage, ReadOnlyNote } from "../components/page";
import { Loaded, mayDo } from "../components/shared";
import type { PropertySearch } from "./search";

/** Alta de un contrato (`/contracts/new`, RF-MAN-45). */
export function ContractNewPage({ household, preset, onSaved, onCancel }: { household: HouseholdView; preset: PropertySearch; onSaved(contractId: string): void; onCancel(): void }) {
  const t = useTranslations();
  const properties = useProperties(household.id);
  return (
    <ChildPage household={household} parent="contracts" title={t("maintenance.contracts.new")} testId="contract-new-page">
      {mayDo(household, "maintenance.contract.create") ? (
        <Loaded query={properties}>
          {({ items }) => {
            const start = items.find((property) => property.id === preset.propertyId) ?? items.find((property) => property.isDefault) ?? items[0];
            return <ContractForm household={household} properties={items} preset={{ propertyId: start?.id }} onSaved={onSaved} onCancel={onCancel} />;
          }}
        </Loaded>
      ) : (
        <Card>
          <ReadOnlyNote />
        </Card>
      )}
    </ChildPage>
  );
}

/** Edición de un contrato (`/contracts/{contractId}/edit`). */
export function ContractEditPage({ household, contractId, onDone }: { household: HouseholdView; contractId: string; onDone(): void }) {
  const t = useTranslations();
  const contract = useContract(household.id, contractId);
  const properties = useProperties(household.id, { includeArchived: true });
  return (
    <ChildPage household={household} parent="contracts" title={t("maintenance.contracts.edit")} testId="contract-edit-page">
      {mayDo(household, "maintenance.contract.update") ? (
        <Loaded query={contract} notFound={t("maintenance.contracts.missing")}>
          {(data) => (
            <Loaded query={properties}>
              {(list) => <ContractForm household={household} contract={data} properties={list.items.filter((property) => property.archivedAt === null || property.id === data.propertyId)} onSaved={onDone} onCancel={onDone} />}
            </Loaded>
          )}
        </Loaded>
      ) : (
        <Card>
          <ReadOnlyNote />
        </Card>
      )}
    </ChildPage>
  );
}
