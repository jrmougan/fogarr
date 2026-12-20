import { createFileRoute } from "@tanstack/react-router";
import { ssoErrorSearch } from "@/core/auth";
import { AccountSecurityPage } from "@/core/components";

// Seguridad: contraseña (RF-NUC-13), verificación en dos pasos (RF-NUC-15) y SSO (RF-NUC-16).
export const Route = createFileRoute("/_app/account/security")({
  // `?ssoError=` lo pone el servidor al volver de un vínculo fallido.
  validateSearch: ssoErrorSearch,
  component: SecurityRoute,
});

function SecurityRoute() {
  const { ssoError } = Route.useSearch();
  return <AccountSecurityPage ssoError={ssoError ?? null} />;
}
