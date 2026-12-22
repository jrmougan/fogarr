import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useSupplies } from "@fogarr/module-pets/client/use-supplies";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import { can, type HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";
import { actionLinkClass, linkClass, mayWrite, PagedList } from "./shared";
import { useSupplyText } from "./supply-text";

/** Los suministros de una mascota y los de todas; se compran y se cambian en su pantalla. */
export function PetSuppliesSection({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const text = useSupplyText(household);
  const allowed = can(household, "pets.supply.read");
  const supplies = useSupplies(household.id, { petId: pet.id, enabled: allowed });
  if (!allowed) return null;
  const items = (supplies.data?.pages ?? []).flatMap((page) => page.items);
  const params = { householdId: household.id };
  return (
    <section className="flex flex-col gap-3" data-testid="pet-supplies">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("pets.nav.supplies")}</h2>
        {mayWrite(household, pet, "pets.supply.manage") ? (
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/pets/supplies" params={params} search={{ add: true, pet: pet.id }} data-testid="pet-supply-new">
              <Icon name="Plus" />
              {t("pets.supplies.new")}
            </Link>
          </Button>
        ) : null}
      </header>
      <PagedList query={supplies} isEmpty={items.length === 0} empty={<p className="text-sm text-muted">{t("pets.supplies.empty")}</p>}>
        <ul className="flex flex-col gap-2">
          {items.map((supply) => (
            <li key={supply.id} className="rounded-card border border-border bg-surface px-3 py-1" data-testid="pet-supply">
              <Link to="/h/$householdId/pets/supplies" params={params} search={{ supply: supply.id }} className={`inline-flex min-h-11 items-center font-medium break-words ${linkClass}`}>
                {supply.name}
              </Link>
              <p className="pb-2 text-sm text-muted">{[...(supply.petId === null ? [text.owner(supply)] : []), text.runOut(supply)].join(" · ")}</p>
            </li>
          ))}
        </ul>
      </PagedList>
      <Link to="/h/$householdId/pets/supplies" params={params} className={actionLinkClass}>
        {t("pets.supplies.openAll")}
      </Link>
    </section>
  );
}
