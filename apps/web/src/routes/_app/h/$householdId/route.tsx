import { createFileRoute, Outlet } from "@tanstack/react-router";
import { HouseholdShell } from "@/core/components";
import { loadHousehold } from "@/core/household";

// Carcasa del hogar: carga el hogar de la URL (404 si no existe o no se tiene acceso) y
// lo deja en el contexto para las guardas de los módulos.
export const Route = createFileRoute("/_app/h/$householdId")({
  beforeLoad: async ({ context, params }) => ({ household: await loadHousehold(context, params.householdId) }),
  component: HouseholdLayout,
});

function HouseholdLayout() {
  const { household, registry } = Route.useRouteContext();
  return (
    <HouseholdShell household={household} registry={registry}>
      <Outlet />
    </HouseholdShell>
  );
}
