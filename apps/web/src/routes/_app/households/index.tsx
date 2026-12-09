import { createFileRoute } from "@tanstack/react-router";
import { HouseholdsPage } from "@/core/components";

// Selector de hogares (RF-NUC-23).
export const Route = createFileRoute("/_app/households/")({
  component: HouseholdsPage,
});
