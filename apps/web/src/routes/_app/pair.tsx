import { createFileRoute } from "@tanstack/react-router";
import { PairPage } from "@/core/components";

// Vincular un dispositivo (RF-NUC-153): consentimiento del emparejamiento iniciado desde el
// móvil. La guarda de `_app` exige sesión y conserva la dirección completa para volver.
export const Route = createFileRoute("/_app/pair")({
  component: PairRoute,
});

function PairRoute() {
  const { session } = Route.useRouteContext();
  // La cadena de consulta se lee tal cual llegó, sin pasar por el enrutador: lo que se
  // enseña y lo que se envía es exactamente lo que pidió la aplicación.
  return <PairPage session={session} search={window.location.search} />;
}
