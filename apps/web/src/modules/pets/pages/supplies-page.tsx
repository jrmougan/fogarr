import { useState } from "react";
import { useTranslations } from "use-intl";
import { usePets } from "@fogarr/module-pets/client/use-pets";
import { useSupplies, useSupply } from "@fogarr/module-pets/client/use-supplies";
import type { Supply } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";
import { PetsPage, ReadOnlyNote } from "../components/page";
import { PurchaseForm } from "../components/purchase-form";
import { SavedNotice } from "../components/saved-notice";
import { EmptyState, Loaded, mayDo, PagedList } from "../components/shared";
import { SupplyCard } from "../components/supply-card";
import { SupplyForm } from "../components/supply-form";
import type { SuppliesSearch } from "./supplies-search";

interface Editing {
  kind: "edit" | "purchase";
  supply: Supply;
}

/** Suministros (RF-MAS-91 a 93): primero el que antes se acaba; el del enlace, arriba y con sus compras. */
export function SuppliesPage({ household, search, onSearch }: { household: HouseholdView; search: SuppliesSearch; onSearch(search: SuppliesSearch): void }) {
  const t = useTranslations();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saved, setSaved] = useState<{ reason?: string } | null>(null);
  const [inactive, setInactive] = useState(false);
  const pets = usePets(household.id);
  const list = useSupplies(household.id, { includeInactive: inactive });
  const linked = useSupply(household.id, search.supply ?? "", { enabled: search.supply !== undefined });
  const items = (list.data?.pages ?? []).flatMap((page) => page.items).filter((supply) => supply.id !== search.supply);
  const manage = mayDo(household, "pets.supply.manage");

  function open(next: Editing): void {
    setSaved(null);
    setEditing(next);
  }
  /** De vuelta en la lista, con el suministro tocado arriba. */
  function done(supplyId: string, reason?: string): void {
    setEditing(null);
    setSaved(reason ? { reason } : {});
    onSearch({ supply: supplyId });
  }
  const close = () => {
    setEditing(null);
    if (search.add) onSearch({});
  };

  if (editing?.kind === "purchase") {
    return (
      <PetsPage household={household} title={t("pets.supplies.purchaseOf", { name: editing.supply.name })} testId="supply-purchase-page">
        <PurchaseForm household={household} supply={editing.supply} onCancel={close} onSaved={({ supplyId, cost }) => done(supplyId, cost?.warning && cost.status !== "LINKED" ? cost.warning.reason : undefined)} />
      </PetsPage>
    );
  }
  if (editing || search.add) {
    return (
      <PetsPage household={household} title={t(editing ? "pets.supplies.edit" : "pets.supplies.new")} testId="supply-form-page">
        {manage ? (
          <Loaded query={pets}>
            {(data) => (
              <SupplyForm
                household={household}
                pets={data.items}
                petId={search.pet}
                {...(editing ? { supply: editing.supply } : {})}
                onSaved={(supply) => done(supply.id)}
                onCancel={close}
                onRemoved={() => {
                  setEditing(null);
                  onSearch({});
                }}
              />
            )}
          </Loaded>
        ) : (
          <ReadOnlyNote />
        )}
      </PetsPage>
    );
  }

  const card = (supply: Supply, highlighted = false) => <SupplyCard key={supply.id} household={household} supply={supply} highlighted={highlighted} onEdit={() => open({ kind: "edit", supply })} onPurchase={() => open({ kind: "purchase", supply })} />;
  return (
    <PetsPage
      household={household}
      title={t("pets.nav.supplies")}
      back="home"
      testId="supplies-page"
      action={
        manage ? (
          <Button
            variant="secondary"
            onClick={() => {
              setSaved(null);
              onSearch({ add: true });
            }}
            data-testid="supply-new"
          >
            <Icon name="Plus" />
            {t("pets.supplies.new")}
          </Button>
        ) : null
      }
    >
      {saved ? <SavedNotice reason={saved.reason} /> : null}
      {search.supply ? (
        <Loaded query={linked} notFound={t("pets.common.recordMissing")}>
          {(supply) => <ul>{card(supply, true)}</ul>}
        </Loaded>
      ) : null}
      <PagedList query={list} isEmpty={items.length === 0} empty={search.supply ? null : <EmptyState text={t("pets.supplies.empty")} testId="supplies-empty" />}>
        <ul className="flex flex-col gap-3" data-testid="supplies">
          {items.map((supply) => card(supply))}
        </ul>
      </PagedList>
      <Button variant="ghost" className="self-start" aria-pressed={inactive} onClick={() => setInactive((value) => !value)} data-testid="supplies-inactive">
        {t(inactive ? "pets.supplies.hideInactive" : "pets.supplies.showInactive")}
      </Button>
    </PetsPage>
  );
}
