import { createFileRoute } from "@tanstack/react-router";
import { AdminBackupsPage } from "@/core/components";

// Copias de seguridad (RF-NUC-133).
export const Route = createFileRoute("/_app/admin/backups")({
  component: AdminBackupsPage,
});
