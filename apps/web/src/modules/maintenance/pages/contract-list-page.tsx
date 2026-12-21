import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useContracts } from "@fogarr/module-maintenance/client/use-contracts";
import { MAINTENANCE_CONTRACT_KINDS, type ContractSummary } from "@fogarr/module-maintenance/domain/types";
import { useToday } from "@/core/components";
import type { HouseholdView } from "@/core/household";
import { Button, CheckboxField, Icon, SelectField } from "@/ui";
import { ContractRow } from "../components/contract-row";
import { TabbedPage } from "../components/page";
import { PropertySelector, usePropertyScope } from "../components/property-scope";
import { EmptyState, mayDo, PagedList } from "../components/shared";
import { compact, type ContractSearch } from "./search";

const GROUPS = ["soon", "active", "ended"] as const;

/** Los que vencen en 60 días, los demás y los de baja; dentro de cada grupo, el orden del servidor (por renovación). */
export function groupContracts(contracts: readonly ContractSummary[]): Array<{ group: (typeof GROUPS)[number]; items: ContractSummary[] }> {
  const groupOf = (contract: ContractSummary) => (contract.status === "ENDED" ? "ended" : contract.expiresSoon ? "soon" : "active");
  return GROUPS.map((group) => ({ group, items: contracts.filter((contract) => groupOf(contract) === group) })).filter((entry) => entry.items.length > 0);
}

/** Contratos y suministros (`/contracts`, RF-MAN-46 e). */
export function ContractListPage({ household, search, onSearch }: { household: HouseholdView; search: ContractSearch; onSearch(next: ContractSearch): void }) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const set = (patch: { [K in keyof ContractSearch]?: ContractSearch[K] | undefined }) => onSearch(compact({ ...search, ...patch }));
  const scope = usePropertyScope(household, search.propertyId, (propertyId) => set({ propertyId }));
  const list = useContracts(household.id, {
    status: search.ended ? "ALL" : "ACTIVE",
    ...(scope.propertyId ? { propertyId: scope.propertyId } : {}),
    ...(search.kind ? { kind: search.kind } : {}),
  });
  const contracts = (list.data?.pages ?? []).flatMap((page) => page.items);
  const filtered = Boolean(search.kind || search.ended);
  const add = mayDo(household, "maintenance.contract.create") ? (
    <Button asChild>
      <Link to="/h/$householdId/maintenance/contracts/new" params={{ householdId: household.id }} search={scope.propertyId ? { propertyId: scope.propertyId } : {}} data-testid="contract-new">
        <Icon name="Plus" />
        {t("maintenance.contracts.new")}
      </Link>
    </Button>
  ) : null;
  return (
    <TabbedPage household={household} title={t("maintenance.nav.contracts")} action={add} testId="contracts-page">
      <PropertySelector scope={scope} />
      <details className="rounded-card border border-border px-3" open={filtered || undefined}>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm">{t("maintenance.common.filters")}</summary>
        <div className="flex flex-col gap-3 pb-3">
          <SelectField
            label={t("maintenance.contracts.kind")}
            value={search.kind ?? ""}
            options={[{ value: "", label: t("maintenance.contracts.allKinds") }, ...MAINTENANCE_CONTRACT_KINDS.map((value) => ({ value, label: t(`maintenance.contractKind.${value}`) }))]}
            onChange={(event) => set({ kind: MAINTENANCE_CONTRACT_KINDS.find((value) => value === event.target.value) })}
          />
          <CheckboxField label={t("maintenance.contracts.showEnded")} checked={search.ended === true} onChange={(event) => set({ ended: event.target.checked ? true : undefined })} />
        </div>
      </details>
      <PagedList query={list} isEmpty={contracts.length === 0} empty={<EmptyState text={t(filtered ? "maintenance.contracts.noMatch" : "maintenance.contracts.empty")} testId="contracts-empty" />}>
        {groupContracts(contracts).map(({ group, items }) => (
          <section key={group} className="flex flex-col gap-2" data-testid={`contracts-${group}`}>
            <h2 className="text-base font-semibold">{t(`maintenance.contracts.group.${group}`)}</h2>
            <ul className="flex flex-col gap-2">
              {items.map((contract) => (
                <ContractRow key={contract.id} householdId={household.id} contract={contract} today={today} showProperty={scope.several} />
              ))}
            </ul>
          </section>
        ))}
      </PagedList>
    </TabbedPage>
  );
}
