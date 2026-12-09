import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AccountLayout } from "@/core/components";

// Ajustes de la cuenta (RF-NUC-67): perfil y seguridad.
export const Route = createFileRoute("/_app/account")({
  component: AccountRoute,
});

function AccountRoute() {
  return (
    <AccountLayout>
      <Outlet />
    </AccountLayout>
  );
}
