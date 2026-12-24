import { createFileRoute } from "@tanstack/react-router";
import { CustomizePage } from "@/core/components";

// Personalizar el panel y la barra inferior (RF-NUC-65): solo cambia lo que ve quien entra.
export const Route = createFileRoute("/_app/h/$householdId/customize")({
  component: HouseholdCustomize,
});

function HouseholdCustomize() {
  const { household, registry } = Route.useRouteContext();
  return <CustomizePage key={household.id} household={household} registry={registry} />;
}
