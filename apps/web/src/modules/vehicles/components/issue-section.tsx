import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";
import type { HouseholdView } from "@/core/household";
import { Button } from "@/ui";
import { IssueRow } from "./issue-row";
import { actionLinkClass, mayWrite } from "./shared";

/** Averías sin resolver de la ficha y «Apuntar avería» (RF-VEH-18 b). */
export function IssueSection({ household, vehicle }: { household: HouseholdView; vehicle: VehicleDetail }) {
  const t = useTranslations();
  const params = { householdId: household.id, vehicleId: vehicle.id };
  return (
    <section className="flex flex-col gap-3" data-testid="issue-section">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t("vehicles.issues.title")}</h2>
        {mayWrite(household, vehicle, "vehicles.log.create") ? (
          <Button asChild variant="secondary">
            <Link to="/h/$householdId/vehicles/$vehicleId/issues/new" params={params} data-testid="issue-new">
              {t("vehicles.issues.new")}
            </Link>
          </Button>
        ) : null}
      </header>
      {vehicle.openIssues.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {vehicle.openIssues.map((issue) => (
            <IssueRow key={issue.id} householdId={household.id} issue={issue} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t("vehicles.issues.noneOpen")}</p>
      )}
      <Link to="/h/$householdId/vehicles/$vehicleId/issues" params={params} className={actionLinkClass} data-testid="issues-all">
        {t("vehicles.issues.seeAll")}
      </Link>
    </section>
  );
}
