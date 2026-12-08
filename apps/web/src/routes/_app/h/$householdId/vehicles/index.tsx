import { createFileRoute } from "@tanstack/react-router";
import { VehiclesHomePage } from "@/modules/vehicles/pages/vehicles-home-page";

// Fichero fino: la pantalla vive en `src/modules/vehicles/pages`.
export const Route = createFileRoute("/_app/h/$householdId/vehicles/")({
  component: VehiclesHomePage,
});
