import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { useUpcomingCare } from "@fogarr/module-pets/client/use-upcoming";
import { WidgetError, WidgetLoading } from "@/core/components";
import type { WidgetProps } from "@/core/household";
import { Card } from "@/ui";
import { DueRow } from "../components/due";
import { actionLinkClass } from "../components/shared";

const WIDGET_SIZE = 5;
const WIDGET_DAYS = 7;

/** Widget «Próximos cuidados» (RF-MAS-121): lo vencido y lo de los próximos 7 días. */
export function PetsUpcomingWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const household = useHousehold(householdId);
  const upcoming = useUpcomingCare(householdId, { days: WIDGET_DAYS });
  if (household.isPending || upcoming.isPending) return <WidgetLoading title={title} />;
  if (household.isError || upcoming.isError)
    return (
      <WidgetError
        title={title}
        onRetry={() => {
          if (household.isError) void household.refetch();
          if (upcoming.isError) void upcoming.refetch();
        }}
      />
    );
  const { items } = upcoming.data;
  return (
    <Card title={title}>
      {items.length === 0 ? (
        <p className="text-sm text-muted">{t("pets.widget.upcomingEmpty")}</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="widget-pets-upcoming">
          {items.slice(0, WIDGET_SIZE).map((due) => (
            <DueRow key={due.id} household={household.data} due={due} showPet />
          ))}
        </ul>
      )}
      <Link to="/h/$householdId/pets" params={{ householdId }} className={actionLinkClass}>
        {t("pets.widget.open")}
      </Link>
    </Card>
  );
}
