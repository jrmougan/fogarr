import { createFileRoute } from "@tanstack/react-router";
import { AdminStatusPage } from "@/core/components";

// Estado del sistema (RF-NUC-05).
export const Route = createFileRoute("/_app/admin/status")({
  component: AdminStatusPage,
});
