import { createFileRoute } from "@tanstack/react-router";
import { AdminSettingsPage } from "@/core/components";
import { ensureMessages } from "@/core/i18n";

// Ajustes de la instancia (RF-NUC-22 y RF-NUC-77). Nombra los módulos retirados: hacen falta sus textos.
export const Route = createFileRoute("/_app/admin/settings")({
  beforeLoad: ({ context }) => ensureMessages(context.registry.manifests.map((manifest) => manifest.messages)),
  component: AdminSettingsRoute,
});

function AdminSettingsRoute() {
  const { registry } = Route.useRouteContext();
  return <AdminSettingsPage registry={registry} />;
}
