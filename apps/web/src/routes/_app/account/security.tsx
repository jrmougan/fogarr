import { createFileRoute } from "@tanstack/react-router";
import { AccountSecurityPage } from "@/core/components";

// Seguridad: cambiar la contraseña (RF-NUC-13).
export const Route = createFileRoute("/_app/account/security")({
  component: AccountSecurityPage,
});
