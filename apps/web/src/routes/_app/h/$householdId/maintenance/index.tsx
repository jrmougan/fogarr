import { createFileRoute } from "@tanstack/react-router";
import { MaintenanceHomePage } from "@/modules/maintenance/pages/maintenance-home-page";

// Fichero fino: la pantalla vive en `src/modules/maintenance/pages`.
export const Route = createFileRoute("/_app/h/$householdId/maintenance/")({
  component: MaintenanceHomePage,
});
