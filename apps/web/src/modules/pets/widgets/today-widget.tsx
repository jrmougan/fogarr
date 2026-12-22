import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { WidgetError, WidgetLoading } from "@/core/components";
import { toHouseholdView, type WidgetProps } from "@/core/household";
import { Card } from "@/ui";
import { actionLinkClass } from "../components/shared";
import { TodayPanel } from "../components/today-list";

/** Filas de hoy que caben en el panel; las tomas sin confirmar salen siempre todas (RF-MAS-46 b). */
const WIDGET_SIZE = 5;

/** Widget «Mascotas hoy» (RF-MAS-121): lo que queda por hacer, con marcado de un toque. */
export function PetsTodayWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const household = useHousehold(householdId);
  if (household.isPending) return <WidgetLoading title={title} />;
  if (household.isError) return <WidgetError title={title} onRetry={() => void household.refetch()} />;
  return (
    <Card title={title}>
      <TodayPanel household={toHouseholdView(household.data)} max={WIDGET_SIZE} />
      <Link to="/h/$householdId/pets" params={{ householdId }} className={actionLinkClass}>
        {t("pets.widget.open")}
      </Link>
    </Card>
  );
}
