import { createFileRoute } from "@tanstack/react-router";
import { AdminUsersPage } from "@/core/components";

// Cuentas de la instancia (RF-NUC-18).
export const Route = createFileRoute("/_app/admin/users/")({
  component: AdminUsersPage,
});
