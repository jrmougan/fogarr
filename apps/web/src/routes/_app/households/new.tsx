import { createFileRoute } from "@tanstack/react-router";
import { HouseholdCreatePage } from "@/core/components";

// Crear un hogar (RF-NUC-21).
export const Route = createFileRoute("/_app/households/new")({
  component: HouseholdCreatePage,
});
