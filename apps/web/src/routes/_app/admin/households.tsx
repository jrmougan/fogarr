import { createFileRoute } from "@tanstack/react-router";
import { AdminHouseholdsPage } from "@/core/components";

// Hogares de la instancia y su cuota (RF-NUC-68).
export const Route = createFileRoute("/_app/admin/households")({
  component: AdminHouseholdsPage,
});
