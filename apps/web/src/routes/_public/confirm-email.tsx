import { createFileRoute } from "@tanstack/react-router";
import { loadSession } from "@/core/auth";
import { ConfirmEmailPage } from "@/core/components";

// Confirmar el correo de la cuenta (RF-NUC-176 y RF-NUC-177). Pública para poder explicar, sin sesión,
// que hay que entrar y volver a abrir el enlace. El token va en el fragmento de la URL, no en la ruta.
export const Route = createFileRoute("/_public/confirm-email")({
  beforeLoad: async ({ context }) => ({ signedIn: (await loadSession(context)) !== null }),
  component: ConfirmEmailRoute,
});

function ConfirmEmailRoute() {
  const { signedIn } = Route.useRouteContext();
  return <ConfirmEmailPage signedIn={signedIn} />;
}
