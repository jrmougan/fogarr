import { createFileRoute } from "@tanstack/react-router";
import { HouseholdsPage } from "@/core/components";

// Selector de hogares (RF-NUC-23).
export const Route = createFileRoute("/_app/households/")({
  component: HouseholdsRoute,
});

function HouseholdsRoute() {
  const { session } = Route.useRouteContext();
  // Un servidor anterior a la revisión 43 no lo dice: ahí puede cualquiera (RF-NUC-22).
  return <HouseholdsPage canCreate={session.canCreateHouseholds !== false} />;
}
