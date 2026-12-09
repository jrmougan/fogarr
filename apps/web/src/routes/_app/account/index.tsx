import { createFileRoute } from "@tanstack/react-router";
import { AccountProfilePage } from "@/core/components";

// Perfil: nombre, avatar e idioma (RF-NUC-12).
export const Route = createFileRoute("/_app/account/")({
  component: AccountProfileRoute,
});

function AccountProfileRoute() {
  const { session } = Route.useRouteContext();
  return <AccountProfilePage session={session} />;
}
