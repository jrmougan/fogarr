import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useCareTasks } from "@fogarr/module-pets/client/use-care-tasks";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { can } from "@/core/household";
import { Button, Card, Icon } from "@/ui";
import { CareLogButton } from "./care-log-form";
import { CareTaskRow } from "./care-task-row";
import { DietSection } from "./diet-section";
import { PetSuppliesSection } from "./pet-supplies-section";
import { actionLinkClass, EmptyState, isCurrentPet, mayWrite, PagedList } from "./shared";
import { TodayPanel } from "./today-list";

/** Pestaña «Cuidados» de la ficha: lo de hoy de esta mascota, sus rutinas (también las de todas), lo que come y sus suministros. */
export function CareTab({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const allowed = can(household, "pets.care.read");
  const tasks = useCareTasks(household.id, pet.id, { enabled: allowed });
  if (!allowed) return null;
  const items = tasks.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <div className="flex flex-col gap-4" data-testid="care-tab">
      {isCurrentPet(pet) ? (
        <Card title={t("pets.today.title")}>
          <TodayPanel household={household} petId={pet.id} />
          {mayWrite(household, pet, "pets.care.log") ? <CareLogButton household={household} pets={[pet]} /> : null}
        </Card>
      ) : null}
      <section className="flex flex-col gap-3">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{t("pets.care.routines")}</h2>
          {mayWrite(household, pet, "pets.care.manage") ? (
            <Button asChild variant="secondary">
              <Link to="/h/$householdId/pets/care/new" params={{ householdId: household.id }} search={{ pet: pet.id }} data-testid="care-task-new">
                <Icon name="Plus" />
                {t("pets.care.new")}
              </Link>
            </Button>
          ) : null}
        </header>
        <PagedList query={tasks} isEmpty={items.length === 0} empty={<EmptyState text={t("pets.care.empty")} testId="care-empty" />}>
          <ul className="flex flex-col gap-2">
            {items.map((task) => (
              <CareTaskRow key={task.id} household={household} task={task} />
            ))}
          </ul>
        </PagedList>
        <Link to="/h/$householdId/pets/care" params={{ householdId: household.id }} className={actionLinkClass}>
          {t("pets.care.openAll")}
        </Link>
      </section>
      <DietSection household={household} pet={pet} />
      <PetSuppliesSection household={household} pet={pet} />
    </div>
  );
}
