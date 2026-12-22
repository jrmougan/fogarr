import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { PetDetail } from "@fogarr/module-pets/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button } from "@/ui";
import { CarePlansSection } from "./care-plans-section";
import { MedicationSection } from "./medication-section";
import { actionLinkClass, mayWrite } from "./shared";
import { Timeline } from "./timeline";

/** Pestaña «Salud»: apuntar algo, las pautas, la medicación y la cartilla. */
export function HealthTab({ household, pet }: { household: HouseholdView; pet: PetDetail }) {
  const t = useTranslations();
  const params = { householdId: household.id, petId: pet.id };
  return (
    <div className="flex flex-col gap-6" data-testid="health-tab">
      {mayWrite(household, pet, "pets.health.create") ? (
        <div className="flex flex-wrap gap-2" data-testid="health-actions">
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/pets/$petId/vaccinations/new" params={params} data-testid="health-new-vaccination">
              + {t("pets.vaccinations.short")}
            </Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/pets/$petId/dewormings/new" params={params} data-testid="health-new-deworming">
              + {t("pets.dewormings.short")}
            </Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/pets/visits/new" params={{ householdId: household.id }} search={{ pet: pet.id }} data-testid="health-plan-visit">
              + {t("pets.visits.plan")}
            </Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/pets/visits/new" params={{ householdId: household.id }} search={{ pet: pet.id, done: true }} data-testid="health-record-visit">
              + {t("pets.visits.recordDone")}
            </Link>
          </Button>
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/pets/$petId/vaccinations/import" params={params} data-testid="health-import">
              {t("pets.bulk.open")}
            </Link>
          </Button>
        </div>
      ) : null}
      <Link to="/h/$householdId/pets/$petId/health-record" params={params} className={actionLinkClass} data-testid="health-print">
        {t("pets.print.openHealthRecord")}
      </Link>
      <CarePlansSection household={household} pet={pet} />
      <MedicationSection household={household} pet={pet} />
      <Timeline household={household} pet={pet} />
    </div>
  );
}
