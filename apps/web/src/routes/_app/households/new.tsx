import { createFileRoute } from "@tanstack/react-router";
import { HouseholdCreatePage } from "@/core/components";

// Crear un hogar (RF-NUC-21).
export const Route = createFileRoute("/_app/households/new")({
  component: HouseholdCreateRoute,
});

function HouseholdCreateRoute() {
  const { session } = Route.useRouteContext();
  // Un servidor anterior a la revisión 43 no lo dice: ahí puede cualquiera (RF-NUC-22).
  return <HouseholdCreatePage canCreate={session.canCreateHouseholds !== false} />;
}
