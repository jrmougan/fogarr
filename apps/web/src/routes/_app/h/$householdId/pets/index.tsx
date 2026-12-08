import { createFileRoute } from "@tanstack/react-router";
import { PetsHomePage } from "@/modules/pets/pages/pets-home-page";

// Fichero fino: la pantalla vive en `src/modules/pets/pages`.
export const Route = createFileRoute("/_app/h/$householdId/pets/")({
  component: PetsHomePage,
});
